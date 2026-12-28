// shell.js - the frame around the app: the four sections (Image, Video, Music, 3D) and Files,
// the pages of the section that is open, the project card and Settings.
// Wide screens (tablet in landscape, PC): a rail on the left. Narrow screens (phone,
// tablet in portrait): the sections in a bar at the bottom, the pages as tabs under the
// top bar, Settings in the top bar. There is one set of buttons; they are moved between
// the two places when the width changes, so ids stay the same everywhere.
import { h } from './dom.js';
import { SECTIONS, sectionByKey } from '../lib/sections.js';

export const WIDE = '(min-width: 1000px)';

export class Shell {
  /**
   * @param o.rail, o.bnav, o.topbar   the three places the buttons live in
   * @param o.settings                 the Settings button (kept, moved between top bar and rail)
   * @param o.onSection(key)  @param o.onPage(key)  @param o.onFiles()  @param o.onBoard()  @param o.onSwitchProject(anchor)
   */
  constructor(o) {
    Object.assign(this, o);
    this.state = { section: 'image', page: 'create', project: null, running: new Set(), status: '' };
    const btn = (sel, attrs, ...kids) => h(`button.${sel}`, { type: 'button', ...attrs }, ...kids);
    // Five tiles (rail) or five tabs (bottom bar): the four sections, then Files (everything, in its projects and folders).
    this.filesTab = btn('sec.sec-files', { id: 'sec-files', 'aria-pressed': 'false', onclick: () => this.onFiles() },
      h('i.i.i-folder', { 'aria-hidden': 'true' }), h('span', {}, 'Files'));
    this.secBtns = SECTIONS.map((s) => btn('sec', { id: `sec-${s.key}`, 'aria-pressed': 'false', dataset: { sec: s.key }, style: `--sec:${s.color}`, onclick: () => this.onSection(s.key) },
      h(`i.i.${s.icon}`, { 'aria-hidden': 'true' }), h('span', {}, s.label), h('b.sec-dot', { hidden: true, title: 'Something is running here' })));
    this.secs = h('nav.secs', { id: 'sections', 'aria-label': 'Sections' }, ...this.secBtns, this.filesTab);
    // Pages of the open section.
    this.pages = h('nav.pages', { id: 'pages', 'aria-label': 'Pages' });
    // The project card: tap = the project board; the arrow = work in another project (or none).
    this.projName = h('b', {}, 'No project');
    this.projIcon = h('i.i.i-circle', { 'aria-hidden': 'true' });
    this.projCard = btn('proj-open', { id: 'proj-card', 'aria-pressed': 'false', onclick: () => this.onBoard() },
      h('span.proj-ic', {}, this.projIcon), h('span.proj-t', {}, h('small', {}, 'Project'), this.projName));
    this.projSwitch = btn('proj-switch', { id: 'proj-switch', 'aria-label': 'Work in another project', title: 'Work in another project', 'aria-haspopup': 'dialog', onclick: () => this.onSwitchProject(this.proj) },
      h('i.i.i-chevron-down', { 'aria-hidden': 'true' }));
    this.proj = h('div.proj', {}, this.projCard, this.projSwitch);
    this.status = h('div.rail-status', { id: 'rail-status', role: 'status' }, h('b.dot'), h('span'));
    this.foot = h('div.rail-foot', {}, this.status);
    this.rail.replaceChildren(h('div.rail-brand', {}, h('img', { src: 'icons/icon-192.png', alt: '', width: 28, height: 28 }), h('span', {}, 'Comfy UI')), this.proj, this.foot);
    // The page title shown in the top bar when the preset picker is not (Library, LoRAs, Settings...).
    this.title = h('span.page-title', { id: 'page-title' });
    this.topbar.prepend(this.title);
    this.mq = matchMedia(WIDE);
    this.mq.addEventListener('change', () => this.place());
    this.place();
    this.paint();
  }

  get wide() { return this.mq.matches; }

  /** Put the buttons where this width shows them. */
  place() {
    const wide = this.wide;
    document.body.classList.toggle('shell-wide', wide);
    if (wide) {
      this.proj.after(this.secs, this.pages);
      this.foot.append(this.settings);
    } else {
      this.bnav.append(this.secs);
      this.topbar.append(this.pages);
      this.topbar.insertBefore(this.settings, this.pages);
    }
    this.paint();
  }

  /** s: any of { section, page, project: { name } | null, running: Set of section keys, status: { text, tone } } */
  paint(s = {}) {
    Object.assign(this.state, s);
    const st = this.state, sec = sectionByKey(st.section);
    document.body.dataset.sec = sec.key;
    document.documentElement.style.setProperty('--sec', sec.color);
    // Files, Settings and Nodes belong to no section; anything else is the open section's (LoRAs opened from a video preset too).
    const inSection = !['files', 'board', 'settings', 'nodes'].includes(st.page);
    for (const b of this.secBtns) {
      const on = b.dataset.sec === sec.key && inSection;
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
      b.querySelector('.sec-dot').hidden = !st.running.has(b.dataset.sec);
    }
    const key = sec.pages.map(([k]) => k).join();
    if (this.pagesFor !== `${sec.key}:${key}`) {
      this.pagesFor = `${sec.key}:${key}`;
      this.pages.replaceChildren(...sec.pages.map(([k, label, icon]) => h('button.page', { type: 'button', id: `nav-${k}`, 'aria-pressed': 'false', dataset: { page: k }, onclick: () => this.onPage(k) },
        h(`i.i.${icon}`, { 'aria-hidden': 'true' }), h('span', {}, label))));
    }
    for (const b of this.pages.children) { const on = b.dataset.page === st.page; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
    const onFiles = st.page === 'files';
    document.body.classList.toggle('files-page', onFiles || st.page === 'board'); // no section pages beside Files or the board
    this.proj.classList.toggle('on', st.page === 'board'); this.projCard.setAttribute('aria-pressed', String(st.page === 'board'));
    this.filesTab.classList.toggle('on', onFiles); this.filesTab.setAttribute('aria-pressed', String(onFiles));
    this.projName.textContent = st.project?.name || 'No project';
    this.projIcon.className = `i ${st.project ? 'i-clipboard-list' : 'i-circle'}`;
    this.proj.classList.toggle('none', !st.project);
    this.projCard.title = st.project ? `Project board: ${st.project.name}` : 'Project board';
    const names = { files: 'Files', board: 'Project board', settings: 'Settings', nodes: 'Nodes' };
    this.title.textContent = names[st.page] || sec.pages.find(([k]) => k === st.page)?.[1] || '';
    this.status.dataset.tone = st.status?.tone || '';
    this.status.lastChild.textContent = st.status?.text || '';
    this.status.hidden = !st.status?.text;
  }
}
