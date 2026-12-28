package app.jesse.comfyconcept;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Insets;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.provider.MediaStore;
import android.text.InputType;
import android.util.TypedValue;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.DownloadListener;
import android.webkit.ServiceWorkerController;
import android.webkit.ServiceWorkerWebSettings;
import android.webkit.SslErrorHandler;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebBackForwardList;
import android.webkit.WebHistoryItem;
import android.webkit.WebViewClient;
import android.webkit.RenderProcessGoneDetail;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The whole app: a full-screen WebView on the Comfy Concept server, plus the
 * native pieces the web app cannot do by itself (share in, gallery save, share
 * out, keep-awake, file chooser with camera, offline screen).
 */
public class MainActivity extends Activity {
    static final String ACTION_CHANGE_ADDRESS = "app.jesse.comfyconcept.action.CHANGE_ADDRESS";

    private static final String TAILSCALE_PKG = "com.tailscale.ipn";
    private static final int REQ_FILE_CHOOSER = 1;
    private static final int REQ_STORAGE = 2;
    private static final int REQ_MICROPHONE = 4;
    private static final int REQ_SPEECH = 5;   // batch 16: RECORD_AUDIO for talking to Claude
    private static final int BG_COLOR = 0xFF171718; // = @color/app_bg = top bar / action bar colour in app/styles.css

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newFixedThreadPool(2);

    private WebView web;
    private View errorView;
    private TextView errorDetail;
    private TextView errorAddress;
    private NativeBridge bridge;
    private String server;

    private ValueCallback<Uri[]> fileCallback;
    /** Batch 32: until this time the next image file chooser opens the photo gallery (NativeBridge.galleryNext). */
    volatile long galleryUntil = 0;
    private File cameraFile;
    private Uri cameraUri;

    private Runnable pendingStorageAction;
    private android.webkit.PermissionRequest pendingMicRequest; // the page's microphone ask, waiting for RECORD_AUDIO
    private Intent pendingIntent;          // an intent waiting for the first-run address dialog
    private AlertDialog addressDialog;
    private String lastFailedUrl;
    /** COMFY-630: a page of the server is open (from the PC, or the copy kept on this device). */
    private boolean pageShown;
    /** Version 13: what went wrong with this load, or null. It is only shown when no page of the app is open (checkPage). */
    private String pageProblem;
    private static final long PAGE_WAIT_MS = 4000; // the kept page answers after 3 s when the PC is silent (app/sw.js NET_WAIT_MS)
    private boolean clearHistoryOnFinish;
    private int probeGeneration;
    private boolean runActive;             // a run is going (the WebView is not paused)
    private SpeechInput speech;            // batch 16: Android SpeechRecognizer for the Claude box
    private String pendingSpeechLang;      // startSpeech waiting for RECORD_AUDIO
    private View customView;               // batch 43: a video in full screen (WebChromeClient.onShowCustomView)
    private WebChromeClient.CustomViewCallback customViewCallback;
    private android.app.Dialog popupDialog; // batch 43: a target=_blank link, shown over the app

    // ---------------------------------------------------------------- lifecycle

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        setupSystemBars(findViewById(R.id.root));

        web = (WebView) findViewById(R.id.web);
        errorView = findViewById(R.id.error);
        errorDetail = (TextView) findViewById(R.id.error_detail);
        errorAddress = (TextView) findViewById(R.id.error_address);
        findViewById(R.id.btn_retry).setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                retry();
            }
        });
        findViewById(R.id.btn_tailscale).setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                openTailscale();
            }
        });
        findViewById(R.id.btn_address).setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showAddressDialog(false);
            }
        });

        server = ServerConfig.get(this);
        setupWebView();

        // Batch 50: a saved state with an empty history (or one that is not the server's page) used to count as restored,
        // so nothing was loaded and the app showed a blank screen when opened from the launcher icon. Only a real page counts.
        WebBackForwardList saved = savedInstanceState != null ? web.restoreState(savedInstanceState) : null;
        WebHistoryItem savedItem = saved != null && saved.getSize() > 0 ? saved.getCurrentItem() : null;
        boolean restored = savedItem != null && savedItem.getUrl() != null && ServerConfig.isServerUrl(savedItem.getUrl(), server);
        // After a restore (e.g. the process was killed in the background), the
        // original intent was already handled: never re-send a share.
        Intent intent = savedInstanceState != null ? null : getIntent();
        if ((getIntent().getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) intent = null;

        if (!ServerConfig.isConfirmed(this)) {
            pendingIntent = intent;
            showAddressDialog(true);
            return;
        }
        if (restored) {
            probe();
            return;
        }
        handleIntent(intent, true);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (!ServerConfig.isConfirmed(this)) {
            pendingIntent = intent;
            return;
        }
        handleIntent(intent, false);
        // Batch 50: the launcher icon sends a fresh launch to the running app; make sure a page is showing
        if (Intent.ACTION_MAIN.equals(intent != null ? intent.getAction() : null)) ensurePageShowing();
    }

    /** Batch 50: no page (blank WebView) -> load home; otherwise force a repaint and let the page reconnect. */
    private void ensurePageShowing() {
        if (web == null || !ServerConfig.isConfirmed(this)) return;
        String u = web.getUrl();
        if (u == null || u.isEmpty() || "about:blank".equals(u)) { loadHome(); return; }
        web.onResume();
        web.invalidate();
        web.evaluateJavascript(RESUME_JS, null);
    }

    // Back in the foreground: ask the web app to reconnect its websocket at once
    // (app/js/main.js resume(); does nothing on a page without it).
    private static final String RESUME_JS =
            "window.conceptApp&&window.conceptApp.resume&&window.conceptApp.resume();";

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) {
            web.onResume();
            web.evaluateJavascript(RESUME_JS, null);
            String u = web.getUrl();
            if (ServerConfig.isConfirmed(this) && (u == null || u.isEmpty() || "about:blank".equals(u))) loadHome(); // batch 50: never stay blank
            else web.invalidate();
        }
    }

    @Override
    protected void onPause() {
        // While a run is going the WebView keeps working in the background as long
        // as Android keeps the process, so its websocket still gets the results;
        // otherwise pause it as before. (If Android drops it, the page catches up
        // from /history when it comes back.)
        if (web != null && !runActive) web.onPause();
        super.onPause();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (web != null) web.saveState(outState);
    }

    @Override
    protected void onDestroy() {
        if (addressDialog != null && addressDialog.isShowing()) addressDialog.dismiss();
        if (fileCallback != null) {
            fileCallback.onReceiveValue(null);
            fileCallback = null;
        }
        runActive = false;
        closePopup();
        if (speech != null) speech.destroy();
        destroyWebView();
        io.shutdown();
        super.onDestroy();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        // Batch 43: a video in full screen leaves full screen first.
        if (customView != null) {
            hideCustomView();
            return;
        }
        // Batch 40 (item 222): the Nodes view first (ComfyUI's own iframe history entries must not eat Back).
        if (web != null && web.canGoBack()) {
            hideError();
            web.evaluateJavascript("(window.__appBack&&window.__appBack())===true", value -> {
                if (!"true".equals(value) && web != null && web.canGoBack()) web.goBack();
            });
            return;
        }
        // Nothing left to go back to: ask for a second Back within 2 seconds before leaving.
        long now = android.os.SystemClock.elapsedRealtime();
        if (now - lastBackAt > 2000) {
            lastBackAt = now;
            Toast.makeText(getApplicationContext(), "Press Back again to exit", Toast.LENGTH_SHORT).show();
            return;
        }
        super.onBackPressed();
    }

    private long lastBackAt = 0;

    // ---------------------------------------------------------------- intents

    private void handleIntent(Intent intent, boolean fresh) {
        String action = intent != null ? intent.getAction() : null;
        if (Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            receiveShare(intent);
            return;
        }
        if (ACTION_CHANGE_ADDRESS.equals(action)) {
            if (fresh) loadHome();
            showAddressDialog(false);
            return;
        }
        // Plain launch. When the app is already open (onNewIntent), keep the page as it is.
        if (fresh) loadHome();
    }

    @SuppressWarnings("deprecation")
    private static List<Uri> sharedUris(Intent intent) {
        List<Uri> out = new ArrayList<>();
        if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
            ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) {
                for (Uri u : list) if (u != null) out.add(u);
            }
        } else {
            Uri u = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (u != null) out.add(u);
        }
        if (out.isEmpty()) {
            ClipData clip = intent.getClipData();
            if (clip != null) {
                for (int i = 0; i < clip.getItemCount(); i++) {
                    Uri u = clip.getItemAt(i).getUri();
                    if (u != null) out.add(u);
                }
            }
        }
        return out;
    }

    private void receiveShare(Intent intent) {
        List<Uri> uris = sharedUris(intent);
        if (uris.isEmpty()) {
            toast(getString(R.string.share_no_image));
            loadHome();
            return;
        }
        if (uris.size() > 1) toast(getString(R.string.share_multiple));
        else toast(getString(R.string.share_uploading));
        final Uri first = uris.get(0);
        final String text = intent.getStringExtra(Intent.EXTRA_TEXT);
        final String srv = server;
        final Context app = getApplicationContext();
        io.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    final String location = ShareUploader.upload(app, srv, first, text);
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            // Batch 43: the shared picture's page replaces the app's history, so Back
                            // does not reload the page that was open before the share.
                            clearHistoryOnFinish = true;
                            loadServerUrl(ShareUploader.target(srv, location));
                        }
                    });
                } catch (final Exception e) {
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            toast(getString(R.string.share_failed, Net.describe(e)));
                            clearHistoryOnFinish = true;
                            loadHome();
                        }
                    });
                }
            }
        });
    }

    // ---------------------------------------------------------------- web view

    private void setupWebView() {
        boolean debuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        WebView.setWebContentsDebuggingEnabled(debuggable); // off in release builds

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        // Batch 43: target=_blank links (LoRA samples) ask for a new window (onCreateWindow) and open
        // over the app instead of replacing it; scripts still cannot open windows on their own.
        s.setSupportMultipleWindows(true);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        // Batch 43: the video editor starts the next clip's video at a cut, outside a tap: with a
        // gesture required that play() was refused and playback froze at the cut.
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSafeBrowsingEnabled(false); // tailnet-only app; no URL lookups at Google
        s.setUserAgentString(s.getUserAgentString() + " ComfyConceptAndroid/1.0");

        // Service workers (the PWA's shell cache) get the same restrictions.
        ServiceWorkerWebSettings sw = ServiceWorkerController.getInstance().getServiceWorkerWebSettings();
        sw.setAllowContentAccess(false);
        sw.setAllowFileAccess(false);
        sw.setBlockNetworkLoads(false);

        web.setBackgroundColor(BG_COLOR);
        bridge = new NativeBridge(this);
        web.addJavascriptInterface(bridge, NativeBridge.NAME);
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        web.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimetype, long contentLength) {
                onDownload(url, contentDisposition, mimetype);
            }
        });
    }

    private void destroyWebView() {
        if (web == null) return;
        ViewGroup parent = (ViewGroup) web.getParent();
        if (parent != null) parent.removeView(web);
        web.destroy();
        web = null;
    }

    private void loadHome() {
        loadServerUrl(server + "/");
    }

    private void loadServerUrl(String url) {
        if (web == null) return;
        hideError();
        pageShown = false;
        pageProblem = null;
        web.loadUrl(url);
        probe();
    }

    private void retry() {
        String url = lastFailedUrl;
        if (url == null && web != null) url = web.getUrl();
        if (url == null || !ServerConfig.isServerUrl(url, server)) url = server + "/";
        loadServerUrl(url);
    }

    /**
     * The PWA's service worker can serve the cached app shell while the server is
     * unreachable (then the WebView reports no error at all). COMFY-630: that page then
     * works from what the device kept, so it stays. The error screen is for a server that
     * does not answer while no page comes either (first use, or the page keeps loading).
     */
    private void probe() {
        final int gen = ++probeGeneration;
        final String srv = server;
        io.execute(new Runnable() {
            @Override
            public void run() {
                String problem = null;
                try {
                    HttpURLConnection c = Net.open(srv + "/api/config", 10000);
                    try {
                        int code = c.getResponseCode();
                        if (code >= 500) problem = getString(R.string.err_server, code);
                    } finally {
                        c.disconnect();
                    }
                } catch (IOException e) {
                    problem = Net.describe(e);
                }
                if (problem == null) {
                    // Batch 27: remember the address that answered, so it can come back
                    ServerConfig.setLastGood(MainActivity.this, srv);
                    return;
                }
                final String msg = problem;
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        // COMFY-630: the page kept on this device is open: it works without the PC
                        if (gen == probeGeneration && srv.equals(server) && !pageShown) pageFailed(msg);
                    }
                });
            }
        });
    }

    /**
     * Version 13: something went wrong while loading, but the app may still open from the copy kept on
     * this device. The service worker asks the PC first, and the WebView reports that failed request as
     * an error of the page itself, even when the kept page then opens. So the page is looked at before
     * the error screen comes up: when it has finished loading, or after PAGE_WAIT_MS.
     */
    private void pageFailed(String detail) {
        pageProblem = detail == null ? "" : detail;
        final int gen = probeGeneration;
        main.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (gen == probeGeneration) checkPage();
            }
        }, PAGE_WAIT_MS);
    }

    /** Is the app itself open? Then no error screen; otherwise the problem of this load is shown. */
    private void checkPage() {
        if (web == null) return;
        final int gen = probeGeneration;
        web.evaluateJavascript("document.getElementById('app') ? location.href : ''", new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String value) {
                if (web == null || gen != probeGeneration) return;
                String url = value == null ? "" : value.replace("\"", "");
                if (ServerConfig.isServerUrl(url, server)) {
                    pageShown = true;
                    hideError();
                } else if (pageProblem != null) {
                    showError(pageProblem);
                }
            }
        });
    }

    private final class Client extends WebViewClient {
        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            // The bridge only works while the top-level page is on the server.
            bridge.allowed = ServerConfig.isServerUrl(url, server);
            // A new page decides again whether the screen must stay on, and whether a run is going
            // (batch 43: a reload during a run left the WebView unpaused in the background for good).
            setKeepAwake(false);
            runActive = false;
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (pageProblem != null) {
                checkPage(); // the kept page, or the WebView's own error page
            } else if (ServerConfig.isServerUrl(url, server)) {
                pageShown = true;
                hideError();
            }
            if (clearHistoryOnFinish) {
                clearHistoryOnFinish = false;
                view.clearHistory();
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri u = request.getUrl();
            if (ServerConfig.isServerUrl(u.toString(), server)) return false;
            // Never show another origin inside the app: main-frame links open in
            // the browser, other-origin frames are blocked.
            if (request.isForMainFrame()) openExternal(u);
            return true;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame()) return;
            lastFailedUrl = request.getUrl().toString();
            CharSequence d = error.getDescription();
            pageFailed(d != null ? d.toString() : "");
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (request.isForMainFrame() && response.getStatusCode() >= 500) {
                lastFailedUrl = request.getUrl().toString();
                pageFailed(getString(R.string.err_server, response.getStatusCode()));
            }
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel(); // never proceed past a certificate error
            pageFailed(getString(R.string.err_ssl));
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // The renderer crashed or was killed: drop this WebView and start over.
            if (view == web) {
                destroyWebView();
                recreate();
            }
            return true;
        }
    }

    private final class Chrome extends WebChromeClient {
        /** Batch 43: a video's full screen button. The video is shown over everything until Back or its own button. */
        @Override
        public void onShowCustomView(View view, CustomViewCallback callback) {
            if (customView != null) {
                callback.onCustomViewHidden();
                return;
            }
            customView = view;
            customViewCallback = callback;
            view.setBackgroundColor(0xFF000000);
            ((FrameLayout) getWindow().getDecorView()).addView(view,
                    new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            setSystemBarsHidden(true);
        }

        @Override
        public void onHideCustomView() {
            hideCustomView();
        }

        /** Batch 43: a target=_blank link (a LoRA sample) opens over the app; Back closes it. */
        @Override
        public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, android.os.Message resultMsg) {
            if (!isUserGesture || resultMsg == null || !(resultMsg.obj instanceof WebView.WebViewTransport)) return false;
            ((WebView.WebViewTransport) resultMsg.obj).setWebView(openPopup());
            resultMsg.sendToTarget();
            return true;
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            try {
                launchFileChooser(params);
                return true;
            } catch (RuntimeException e) {
                fileCallback = null;
                cameraFile = null;
                cameraUri = null;
                toast(getString(R.string.file_chooser_failed));
                return false;
            }
        }

        /**
         * Batch 7: the page asks for the microphone (recording a voice line). Granted
         * only for the server's own page and only the microphone; Android's
         * RECORD_AUDIO is asked first when the app does not have it yet.
         */
        @Override
        public void onPermissionRequest(final android.webkit.PermissionRequest request) {
            boolean mic = false;
            for (String r : request.getResources()) if (android.webkit.PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) mic = true;
            if (!mic || !ServerConfig.isServerUrl(request.getOrigin().toString(), server)) {
                request.deny();
                return;
            }
            final String[] grant = {android.webkit.PermissionRequest.RESOURCE_AUDIO_CAPTURE};
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                request.grant(grant);
                return;
            }
            pendingMicRequest = request;
            requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, REQ_MICROPHONE);
        }

        @Override
        public void onPermissionRequestCanceled(android.webkit.PermissionRequest request) {
            if (pendingMicRequest == request) pendingMicRequest = null;
        }
    }

    // ---------------------------------------------------------------- full screen video, popups (batch 43)

    private void hideCustomView() {
        if (customView == null) return;
        View v = customView;
        WebChromeClient.CustomViewCallback cb = customViewCallback;
        customView = null;
        customViewCallback = null;
        ((FrameLayout) getWindow().getDecorView()).removeView(v);
        setSystemBarsHidden(false);
        if (cb != null) cb.onCustomViewHidden();
    }

    @SuppressWarnings("deprecation")
    private void setSystemBarsHidden(boolean hidden) {
        Window w = getWindow();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            android.view.WindowInsetsController c = w.getInsetsController();
            if (c == null) return;
            if (hidden) {
                c.hide(WindowInsets.Type.systemBars());
                c.setSystemBarsBehavior(android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            } else {
                c.show(WindowInsets.Type.systemBars());
            }
        } else {
            int base = View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
            w.getDecorView().setSystemUiVisibility(hidden
                    ? base | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    : base);
        }
    }

    /**
     * A WebView for a new-window link, full screen over the app. It shows only the server's
     * own pages (with the app's cookies, so Kid mode still applies); any other address opens
     * in the browser. No scripts. Back (or a download) closes it.
     */
    private WebView openPopup() {
        closePopup();
        final WebView p = new WebView(this);
        WebSettings s = p.getSettings();
        s.setJavaScriptEnabled(false);
        s.setDomStorageEnabled(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setSupportMultipleWindows(false);
        s.setSafeBrowsingEnabled(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setBuiltInZoomControls(true); // pinch to zoom into a sample picture
        s.setDisplayZoomControls(false);
        p.setBackgroundColor(0xFF000000);
        p.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                if (ServerConfig.isServerUrl(request.getUrl().toString(), server)) return false;
                if (request.isForMainFrame()) {
                    openExternal(request.getUrl());
                    closePopup();
                }
                return true;
            }

            @Override
            public void onPageStarted(WebView v, String url, Bitmap favicon) {
                // The first page of a new window may not pass shouldOverrideUrlLoading.
                if (url == null || url.equals("about:blank") || ServerConfig.isServerUrl(url, server)) return;
                v.stopLoading();
                openExternal(Uri.parse(url));
                closePopup();
            }

            @Override
            public void onReceivedSslError(WebView v, SslErrorHandler handler, SslError error) {
                handler.cancel();
            }
        });
        p.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimetype, long contentLength) {
                onDownload(url, contentDisposition, mimetype);
                closePopup();
            }
        });
        final android.app.Dialog d = new android.app.Dialog(this, android.R.style.Theme_Black_NoTitleBar_Fullscreen);
        d.setContentView(p);
        d.setCancelable(true); // Back closes it
        d.setOnDismissListener(new DialogInterface.OnDismissListener() {
            @Override
            public void onDismiss(DialogInterface di) {
                if (popupDialog == d) popupDialog = null;
                // after the current callback: never destroy a WebView from inside its own callback
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        ViewGroup parent = (ViewGroup) p.getParent();
                        if (parent != null) parent.removeView(p);
                        p.destroy();
                    }
                });
            }
        });
        popupDialog = d;
        d.show();
        return p;
    }

    private void closePopup() {
        android.app.Dialog d = popupDialog;
        popupDialog = null;
        if (d != null && d.isShowing()) d.dismiss();
    }

    // ---------------------------------------------------------------- error screen

    private void showError(String detail) {
        String hint = getString(R.string.err_hint);
        errorDetail.setText(detail == null || detail.isEmpty() ? hint : detail + "\n\n" + hint);
        errorAddress.setText(server);
        errorView.setVisibility(View.VISIBLE);
    }

    private void hideError() {
        lastFailedUrl = null;
        errorView.setVisibility(View.GONE);
    }

    private void openTailscale() {
        Intent launch = getPackageManager().getLaunchIntentForPackage(TAILSCALE_PKG);
        if (launch != null) {
            try {
                startActivity(launch);
                return;
            } catch (ActivityNotFoundException ignored) {
                // fall through to the store
            }
        }
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + TAILSCALE_PKG)));
        } catch (ActivityNotFoundException e) {
            openExternal(Uri.parse("https://play.google.com/store/apps/details?id=" + TAILSCALE_PKG));
        }
    }

    private void openExternal(Uri uri) {
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (!scheme.equals("https") && !scheme.equals("http") && !scheme.equals("mailto") && !scheme.equals("tel")) return;
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, uri);
            i.addCategory(Intent.CATEGORY_BROWSABLE);
            startActivity(i);
        } catch (ActivityNotFoundException e) {
            toast(getString(R.string.no_app));
        }
    }

    // ---------------------------------------------------------------- address dialog

    private void showAddressDialog(final boolean firstRun) {
        if (addressDialog != null && addressDialog.isShowing()) return;
        final EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setHint(ServerConfig.DEFAULT_URL);
        input.setText(server);
        input.setSelection(input.getText().length());
        FrameLayout wrap = new FrameLayout(this);
        wrap.setPadding(dp(20), dp(8), dp(20), 0);
        wrap.addView(input);

        AlertDialog.Builder b = new AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
                .setTitle(firstRun ? R.string.address_title_first : R.string.address_title)
                .setMessage(R.string.address_message)
                .setView(wrap)
                .setPositiveButton(firstRun ? R.string.address_connect : R.string.address_save, null)
                .setNeutralButton(R.string.address_default, null)
                .setCancelable(!firstRun);
        if (!firstRun) b.setNegativeButton(android.R.string.cancel, null);
        final AlertDialog d = b.create();
        d.setOnShowListener(new DialogInterface.OnShowListener() {
            @Override
            public void onShow(DialogInterface di) {
                // Set the listeners here so an invalid address keeps the dialog open.
                d.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        String url = ServerConfig.normalize(input.getText().toString());
                        // Batch 27: the placeholder is never a real address
                        if (url != null && url.equals(ServerConfig.DEFAULT_URL)) url = null;
                        if (url == null) {
                            input.setError(getString(R.string.address_invalid));
                            return;
                        }
                        d.dismiss();
                        applyAddress(url, firstRun);
                    }
                });
                // Batch 27: the third button fills in the last address that worked (it used to
                // fill in the placeholder, and saving that lost the real address). With no
                // working address yet it is hidden: the placeholder is only a hint.
                final String good = ServerConfig.getLastGood(MainActivity.this);
                Button neutral = d.getButton(AlertDialog.BUTTON_NEUTRAL);
                if (good == null) {
                    neutral.setVisibility(View.GONE);
                } else {
                    neutral.setOnClickListener(new View.OnClickListener() {
                        @Override
                        public void onClick(View v) {
                            input.setText(good);
                            input.setSelection(input.getText().length());
                        }
                    });
                }
            }
        });
        addressDialog = d;
        d.show();
    }

    private void applyAddress(String url, boolean firstRun) {
        boolean changed = !url.equals(server);
        ServerConfig.set(this, url);
        ServerConfig.setConfirmed(this);
        server = url;
        if (firstRun) {
            Intent p = pendingIntent;
            pendingIntent = null;
            handleIntent(p, true);
            return;
        }
        if (changed) {
            toast(getString(R.string.address_saved));
            clearHistoryOnFinish = true;
            loadHome();
        } else if (errorView.getVisibility() == View.VISIBLE) {
            retry();
        }
    }

    // ---------------------------------------------------------------- file chooser

    private void launchFileChooser(WebChromeClient.FileChooserParams params) {
        String[] accept = params.getAcceptTypes();
        boolean imagesOnly = acceptsOnly(accept, "image/");
        boolean videosOnly = acceptsOnly(accept, "video/");
        // Batch 7: the Import button asks for "image/*,video/*" (a photo or a video).
        boolean media = !imagesOnly && !videosOnly && acceptsOnlyMedia(accept);
        boolean audioOnly = acceptsOnlyAudio(accept);
        boolean multiple = params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE;

        // Batch 32: the "Gallery" button: straight to the phone's photos, no camera and no file browser.
        boolean gallery = imagesOnly && !params.isCaptureEnabled() && System.currentTimeMillis() < galleryUntil;
        galleryUntil = 0;
        if (gallery) {
            Intent g;
            if (Build.VERSION.SDK_INT >= 33) {
                g = new Intent(MediaStore.ACTION_PICK_IMAGES);
                if (multiple) g.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, MediaStore.getPickImagesMaxLimit());
            } else {
                g = new Intent(Intent.ACTION_PICK, MediaStore.Images.Media.EXTERNAL_CONTENT_URI);
                g.setType("image/*");
                if (multiple) g.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            }
            try {
                startActivityForResult(g, REQ_FILE_CHOOSER);
                return;
            } catch (android.content.ActivityNotFoundException e) {
                // no gallery app: fall through to the normal chooser
            }
        }
        // <input capture>: straight to the camera (the web app's "Camera" / "Record video" buttons).
        // Batch 37: the camera is made only here. Every other picker ("from this device",
        // Pick video, Files, Prompt from a photo, LoRA training +) opens the file picker
        // alone, with Drive, Downloads and the gallery, and no Camera choice in front of it.
        if (params.isCaptureEnabled() && !audioOnly) {
            Intent capture = videosOnly ? captureIntent(MediaStore.ACTION_VIDEO_CAPTURE, ".mp4")
                    : captureIntent(MediaStore.ACTION_IMAGE_CAPTURE, ".jpg");
            if (capture != null) {
                startActivityForResult(capture, REQ_FILE_CHOOSER);
                return;
            }
        }
        // Batch 8: OPEN_DOCUMENT, not GET_CONTENT. Newer Android sends an image/video
        // GET_CONTENT to the Photo Picker, which has no Google Drive; the document
        // picker lists Drive (and Downloads, Files ...) in its side menu.
        Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        pick.addCategory(Intent.CATEGORY_OPENABLE);
        // Non-image types (the .json workflow import) use */*: many providers
        // report .json files as octet-stream, which a strict filter would hide.
        if (imagesOnly) pick.setType("image/*");
        else if (videosOnly) pick.setType("video/*");
        else if (media) {
            pick.setType("*/*");
            pick.putExtra(Intent.EXTRA_MIME_TYPES, new String[] {"image/*", "video/*"});
        } else if (audioOnly) {
            // Batch 37: audio slots list audio files only (.ogg/.opus are often application/ogg).
            pick.setType("*/*");
            pick.putExtra(Intent.EXTRA_MIME_TYPES, new String[] {"audio/*", "application/ogg"});
        } else pick.setType("*/*");
        if (multiple) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        // no document picker at all: onShowFileChooser's catch shows "file_chooser_failed"
        startActivityForResult(pick, REQ_FILE_CHOOSER);
    }

    /** Batch 37: only audio entries (audio/* or audio extensions such as .wav, .mp3). */
    private static boolean acceptsOnlyAudio(String[] accept) {
        if (accept == null) return false;
        boolean any = false;
        for (String raw : accept) {
            if (raw == null) continue;
            for (String part : raw.split(",")) {
                String a = part.trim().toLowerCase(Locale.ROOT);
                if (a.isEmpty()) continue;
                any = true;
                boolean audio = a.startsWith("audio/") || a.equals(".wav") || a.equals(".mp3") || a.equals(".m4a")
                        || a.equals(".ogg") || a.equals(".opus") || a.equals(".flac") || a.equals(".aac");
                if (!audio) return false;
            }
        }
        return any;
    }

    /** Every accept entry starts with prefix ("image/", "video/"); image extensions count as image/. */
    private static boolean acceptsOnly(String[] accept, String prefix) {
        if ("image/".equals(prefix)) return acceptsOnlyImages(accept);
        if (accept == null) return false;
        boolean any = false;
        for (String raw : accept) {
            if (raw == null) continue;
            for (String part : raw.split(",")) {
                String a = part.trim().toLowerCase(Locale.ROOT);
                if (a.isEmpty()) continue;
                any = true;
                if (!a.startsWith(prefix)) return false;
            }
        }
        return any;
    }

    /** Only image/* and video/* entries (the Import button). */
    private static boolean acceptsOnlyMedia(String[] accept) {
        if (accept == null) return false;
        boolean any = false;
        for (String raw : accept) {
            if (raw == null) continue;
            for (String part : raw.split(",")) {
                String a = part.trim().toLowerCase(Locale.ROOT);
                if (a.isEmpty()) continue;
                any = true;
                if (!a.startsWith("image/") && !a.startsWith("video/")) return false;
            }
        }
        return any;
    }

    private static boolean allEmpty(String[] accept) {
        for (String a : accept) if (a != null && !a.trim().isEmpty()) return false;
        return true;
    }

    private static boolean acceptsOnlyImages(String[] accept) {
        if (accept == null) return false;
        boolean any = false;
        for (String raw : accept) {
            if (raw == null) continue;
            for (String part : raw.split(",")) {
                String a = part.trim().toLowerCase(Locale.ROOT);
                if (a.isEmpty()) continue;
                any = true;
                boolean image = a.startsWith("image/") || a.equals(".png") || a.equals(".jpg") || a.equals(".jpeg")
                        || a.equals(".webp") || a.equals(".gif") || a.equals(".bmp") || a.equals(".heic");
                if (!image) return false;
            }
        }
        return any;
    }

    /** ACTION_IMAGE_CAPTURE / ACTION_VIDEO_CAPTURE writing into cache/camera/ through CacheFileProvider, or null if no camera app. */
    private Intent captureIntent(String action, String ext) {
        Intent i = new Intent(action);
        List<ResolveInfo> handlers = getPackageManager().queryIntentActivities(i, PackageManager.MATCH_DEFAULT_ONLY);
        if (handlers == null || handlers.isEmpty()) return null;
        File dir = CacheFileProvider.dir(this, CacheFileProvider.DIR_CAMERA);
        File[] old = dir.listFiles();
        if (old != null) {
            long cutoff = System.currentTimeMillis() - 24L * 60 * 60 * 1000;
            for (File f : old) if (f.lastModified() < cutoff) f.delete();
        }
        cameraFile = new File(dir, "capture_" + System.currentTimeMillis() + ext);
        cameraUri = CacheFileProvider.uriFor(CacheFileProvider.DIR_CAMERA, cameraFile.getName());
        int flags = Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION;
        i.putExtra(MediaStore.EXTRA_OUTPUT, cameraUri);
        i.setClipData(ClipData.newRawUri("", cameraUri));
        i.addFlags(flags);
        // Grant explicitly too: when launched from the chooser's extra intents the
        // intent's own grant flags are not always applied.
        for (ResolveInfo r : handlers) {
            if (r.activityInfo != null) grantUriPermission(r.activityInfo.packageName, cameraUri, flags);
        }
        return i;
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode != REQ_FILE_CHOOSER) {
            super.onActivityResult(requestCode, resultCode, data);
            return;
        }
        ValueCallback<Uri[]> cb = fileCallback;
        fileCallback = null;
        Uri[] result = null;
        if (resultCode == RESULT_OK) {
            result = urisFrom(data);
            boolean usable = false;
            if (result != null) {
                for (Uri u : result) {
                    if (!u.equals(cameraUri)) usable = true;
                }
            }
            // Camera apps usually return no data: the photo is in our file.
            if (!usable) result = cameraFile != null && cameraFile.length() > 0 ? new Uri[] {cameraUri} : null;
        }
        if (cameraUri != null) {
            revokeUriPermission(cameraUri, Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        }
        cameraFile = null;
        cameraUri = null;
        if (cb != null) cb.onReceiveValue(result);
    }

    private static Uri[] urisFrom(Intent data) {
        if (data == null) return null;
        List<Uri> out = new ArrayList<>();
        ClipData clip = data.getClipData();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri u = clip.getItemAt(i).getUri();
                if (u != null) out.add(u);
            }
        }
        if (out.isEmpty() && data.getData() != null) out.add(data.getData());
        return out.isEmpty() ? null : out.toArray(new Uri[0]);
    }

    // ---------------------------------------------------------------- save / share / downloads

    /** Called from the bridge (UI thread). */
    void requestSave(final String url, final String filename) {
        if (!ServerConfig.isServerUrl(url, server)) {
            toast(getString(R.string.save_blocked));
            return;
        }
        final Context app = getApplicationContext();
        withStoragePermission(new Runnable() {
            @Override
            public void run() {
                toast(getString(R.string.saving));
                io.execute(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            String where = MediaSaver.saveFromUrl(app, url, filename);
                            toastFromBackground(app.getString(R.string.saved_to, where));
                        } catch (Exception e) {
                            toastFromBackground(app.getString(R.string.save_failed, Net.describe(e)));
                        }
                    }
                });
            }
        });
    }

    /** Called from the bridge for blob: downloads (UI thread). */
    void requestSaveData(final String dataUrl, final String filename) {
        final Context app = getApplicationContext();
        withStoragePermission(new Runnable() {
            @Override
            public void run() {
                io.execute(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            String where = MediaSaver.saveDataUrl(app, dataUrl, filename);
                            toastFromBackground(app.getString(R.string.saved_to, where));
                        } catch (Exception e) {
                            toastFromBackground(app.getString(R.string.save_failed, Net.describe(e)));
                        }
                    }
                });
            }
        });
    }

    /** Called from the bridge (UI thread). */
    void shareOut(final String url, final String filename) {
        if (!ServerConfig.isServerUrl(url, server)) {
            toast(getString(R.string.save_blocked));
            return;
        }
        final Context app = getApplicationContext();
        io.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    final File f = MediaSaver.downloadForShare(app, url, filename);
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            startShareIntent(f);
                        }
                    });
                } catch (Exception e) {
                    toastFromBackground(app.getString(R.string.share_out_failed, Net.describe(e)));
                }
            }
        });
    }

    /** Several files: download each into the share cache, then one ACTION_SEND_MULTIPLE. */
    void shareOutMany(final String json) {
        final java.util.ArrayList<String[]> list = new java.util.ArrayList<>();
        final java.util.Set<String> used = new java.util.HashSet<>();
        try {
            org.json.JSONArray a = new org.json.JSONArray(json);
            for (int i = 0; i < a.length() && i < 50; i++) {
                org.json.JSONObject o = a.getJSONObject(i);
                String url = o.optString("url", null), name = o.optString("name", "file");
                if (url == null || !ServerConfig.isServerUrl(url, server)) {
                    toast(getString(R.string.save_blocked));
                    return;
                }
                list.add(new String[] { url, uniqueName(name, used) });
            }
        } catch (org.json.JSONException e) {
            return;
        }
        if (list.isEmpty()) return;
        final Context app = getApplicationContext();
        io.execute(new Runnable() {
            @Override
            public void run() {
                final java.util.ArrayList<File> files = new java.util.ArrayList<>();
                try {
                    for (String[] f : list) files.add(MediaSaver.downloadForShare(app, f[0], f[1]));
                } catch (Exception e) {
                    toastFromBackground(app.getString(R.string.share_out_failed, Net.describe(e)));
                    return;
                }
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        startShareIntentMany(files);
                    }
                });
            }
        });
    }

    /**
     * Batch 43: two shared files with the same name would land on one cache file (sent twice):
     * "a.png", "a.png" -> "a.png", "a (2).png".
     */
    static String uniqueName(String name, java.util.Set<String> used) {
        String clean = MediaSaver.fileName(name, null);
        String base = clean, ext = "";
        int dot = clean.lastIndexOf('.');
        if (dot > 0) {
            base = clean.substring(0, dot);
            ext = clean.substring(dot);
        }
        String n = clean;
        for (int k = 2; !used.add(n.toLowerCase(Locale.ROOT)); k++) n = base + " (" + k + ")" + ext;
        return n;
    }

    private void startShareIntentMany(java.util.List<File> files) {
        if (isFinishing()) return;
        if (files.size() == 1) {
            startShareIntent(files.get(0));
            return;
        }
        java.util.ArrayList<Uri> uris = new java.util.ArrayList<>();
        ClipData clip = null;
        for (File f : files) {
            Uri uri = CacheFileProvider.uriFor(CacheFileProvider.DIR_SHARED, f.getName());
            uris.add(uri);
            if (clip == null) clip = ClipData.newRawUri(f.getName(), uri);
            else clip.addItem(new ClipData.Item(uri));
        }
        Intent send = new Intent(Intent.ACTION_SEND_MULTIPLE);
        send.setType("*/*");
        send.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
        send.setClipData(clip);
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        Intent chooser = Intent.createChooser(send, getString(R.string.share_title));
        chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startActivity(chooser);
        } catch (ActivityNotFoundException e) {
            toast(getString(R.string.no_app));
        }
    }

    private void startShareIntent(File f) {
        if (isFinishing()) return;
        Uri uri = CacheFileProvider.uriFor(CacheFileProvider.DIR_SHARED, f.getName());
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType(CacheFileProvider.mimeForName(f.getName()));
        send.putExtra(Intent.EXTRA_STREAM, uri);
        send.setClipData(ClipData.newRawUri(f.getName(), uri));
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        Intent chooser = Intent.createChooser(send, getString(R.string.share_title));
        chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startActivity(chooser);
        } catch (ActivityNotFoundException e) {
            toast(getString(R.string.no_app));
        }
    }

    /**
     * From the web app (NativeBridge.runStatus, UI thread). Batch 8: no notification
     * and no foreground service; while a run is going the WebView is not paused, and
     * the phone vibrates once when it ends.
     */
    void setRunStatus(int current, int total, boolean running, int done) {
        if (running) {
            runActive = true;
        } else if (runActive) {
            runActive = false;
            if (total > 0) vibrate();
        }
    }

    @SuppressWarnings("deprecation")
    private void vibrate() {
        Vibrator v;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            VibratorManager vm = getSystemService(VibratorManager.class);
            v = vm == null ? null : vm.getDefaultVibrator();
        } else {
            v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
        }
        if (v == null || !v.hasVibrator()) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) v.vibrate(VibrationEffect.createWaveform(new long[] {0, 120, 90, 120}, -1));
        else v.vibrate(new long[] {0, 120, 90, 120}, -1);
    }

    void setKeepAwake(boolean on) {
        Window w = getWindow();
        if (on) w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else w.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    /** Every WebView download goes to the same gallery/Downloads save path. */
    private void onDownload(String url, String contentDisposition, String mimetype) {
        if (url == null) return;
        String mime = Net.cleanMime(mimetype);
        if (url.startsWith("data:")) {
            requestSaveData(url, URLUtil.guessFileName(url, contentDisposition, mime));
            return;
        }
        if (url.startsWith("blob:")) {
            // A blob only exists inside the page: let the page read it and hand it over.
            String name = URLUtil.guessFileName(url, contentDisposition, mime);
            String js = "(function(u,n){fetch(u).then(function(r){return r.blob();}).then(function(b){"
                    + "var fr=new FileReader();fr.onload=function(){window." + NativeBridge.NAME + ".saveDataUrl(fr.result,n);};"
                    + "fr.onerror=function(){window." + NativeBridge.NAME + ".reportError('could not read the file');};"
                    + "fr.readAsDataURL(b);}).catch(function(e){window." + NativeBridge.NAME + ".reportError(String(e&&e.message||e));});})("
                    + JSONObject.quote(url) + "," + JSONObject.quote(name) + ");";
            if (web != null) web.evaluateJavascript(js, null);
            return;
        }
        if (ServerConfig.isServerUrl(url, server)) {
            requestSave(url, downloadName(url, contentDisposition, mime));
            return;
        }
        openExternal(Uri.parse(url));
    }

    /** /comfy/view?filename=x.png -> x.png; otherwise the usual guess. */
    private static String downloadName(String url, String contentDisposition, String mime) {
        try {
            String f = Uri.parse(url).getQueryParameter("filename");
            if (f != null && !f.isEmpty()) return f;
        } catch (RuntimeException ignored) {
            // not a hierarchical URI
        }
        return URLUtil.guessFileName(url, contentDisposition, mime);
    }

    /** Android 8-9 need WRITE_EXTERNAL_STORAGE to write into Pictures/; 10+ do not. */
    private void withStoragePermission(Runnable action) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                || checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED) {
            action.run();
            return;
        }
        pendingStorageAction = action;
        requestPermissions(new String[] {Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (requestCode == REQ_SPEECH) {
            String lang = pendingSpeechLang;
            pendingSpeechLang = null;
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) speech().start(lang);
            else speech().fail("Microphone access was refused");
            return;
        }
        if (requestCode == REQ_MICROPHONE) {
            android.webkit.PermissionRequest r = pendingMicRequest;
            pendingMicRequest = null;
            if (r == null) return;
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) r.grant(new String[] {android.webkit.PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            else r.deny();
            return;
        }
        if (requestCode != REQ_STORAGE) {
            super.onRequestPermissionsResult(requestCode, permissions, grantResults);
            return;
        }
        Runnable action = pendingStorageAction;
        pendingStorageAction = null;
        if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            if (action != null) action.run();
        } else {
            toast(getString(R.string.save_permission_denied));
        }
    }

    // ---------------------------------------------------------------- system bars

    /**
     * Edge-to-edge on every version (Android 15 forces it anyway): the content
     * draws behind the status and navigation bars, and the root view takes the
     * bar (and keyboard) insets as padding, so its background (#171718, same as
     * the web UI) shows behind the bars and nothing is covered.
     */
    @SuppressWarnings("deprecation")
    private void setupSystemBars(View root) {
        Window w = getWindow();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            w.setDecorFitsSystemWindows(false);
        } else {
            root.setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
        if (Build.VERSION.SDK_INT < 35) {
            // Ignored on Android 15+, where the bars are always transparent.
            w.setStatusBarColor(BG_COLOR);
            w.setNavigationBarColor(BG_COLOR);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            w.setStatusBarContrastEnforced(false);
            w.setNavigationBarContrastEnforced(false);
        }
        root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override
            public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    Insets i = insets.getInsets(WindowInsets.Type.systemBars()
                            | WindowInsets.Type.displayCutout()
                            | WindowInsets.Type.ime());
                    v.setPadding(i.left, i.top, i.right, i.bottom);
                    return WindowInsets.CONSUMED;
                }
                v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                        insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
                return insets.consumeSystemWindowInsets();
            }
        });
        root.requestApplyInsets();
    }

    // ---------------------------------------------------------------- speech (batch 16)

    private SpeechInput speech() {
        if (speech == null) speech = new SpeechInput(this, web);
        return speech;
    }

    boolean speechAvailable() {
        return SpeechInput.available(this);
    }

    /** The Claude box's mic: asks for RECORD_AUDIO the first time, then listens. */
    void startSpeech(String lang) {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            speech().start(lang);
            return;
        }
        pendingSpeechLang = lang;
        requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, REQ_SPEECH);
    }

    void stopSpeech() {
        if (speech != null) speech.stop();
    }

    void cancelSpeech() {
        if (speech != null) speech.cancel();
    }

    // ---------------------------------------------------------------- helpers

    void toast(String msg) {
        Toast.makeText(getApplicationContext(), msg, Toast.LENGTH_LONG).show();
    }

    private void toastFromBackground(final String msg) {
        main.post(new Runnable() {
            @Override
            public void run() {
                toast(msg);
            }
        });
    }

    private int dp(int v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }
}
