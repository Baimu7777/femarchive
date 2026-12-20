const key = 'femarchive:seen-release';
export function shouldShow(storage, version, hash) {
  return Boolean(version) && !hash && storage.getItem(key) !== version;
}
export function markShown(storage, version) {
  storage.setItem(key, version);
}

function mountReleaseNotice(dialog) {
  const version=dialog.dataset.release;
  const seen=()=>{
    // Session storage is a fallback when durable storage is unavailable.
    let available=false;
    for (const type of ['localStorage','sessionStorage']) {
      try {
        if (!shouldShow(window[type],version,location.hash)) return true;
        available=true;
      } catch {}
    }
    return !available;
  };
  function show(){
    if (seen() || document.hidden || document.querySelector('dialog[open]')) return;
    if (!document.documentElement.classList.contains('skip-home-intro') &&
        !document.body.classList.contains('home-hero-dismissed')) return;
    dialog.showModal();
    for (const type of ['localStorage','sessionStorage']) {
      try { markShown(window[type],version); break; } catch {}
    }
    cleanup();
  }
  function cleanup(){
    observer.disconnect();
    document.removeEventListener('visibilitychange',show);
  }
  if (!dialog.showModal || seen()) return;
  const observer = new MutationObserver(show);
  observer.observe(document.body,{attributes:true,attributeFilter:['class']});
  document.addEventListener('visibilitychange',show);
  dialog.querySelector('a').addEventListener('click',()=>dialog.close());
  show();
}
if(typeof document!=='undefined'){
  const notice=document.querySelector('[data-release]');
  if(notice) mountReleaseNotice(notice);
}
