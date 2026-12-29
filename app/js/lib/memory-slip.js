// memory-slip.js - one ComfyUI error that goes away by itself (COMFY-640). No DOM here
// (the app's queue and server/scheduler.js both use it).
// ComfyUI walks its list of loaded models while it frees memory; when the list gets shorter during that
// walk (seen with LTX, right after another model) the run stops with "list index out of range".
// Nothing is wrong with the workflow, and the same run works the second time: so it is sent once more.

/** d: ComfyUI's execution_error message. Only that IndexError, only from its free_memory. */
export function isMemorySlip(d) {
  if (!/(^|\.)IndexError$/.test(String(d?.exception_type || '')) || !/list index out of range/i.test(String(d?.exception_message || ''))) return false;
  const trace = [].concat(d.traceback || []).join('\n');
  return /model_management\.py/.test(trace) && /\bfree_memory\b/.test(trace);
}
