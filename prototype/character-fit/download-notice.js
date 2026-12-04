(() => {
  let timer;
  globalThis.posaDownloadNotice=(state,title)=>{
    let notice=document.getElementById('download-notice');
    if (!notice) {
      notice=document.createElement('div');
      notice.id='download-notice';
      notice.setAttribute('role','status');
      notice.setAttribute('aria-live','polite');
      document.body.append(notice);
    }
    clearTimeout(timer);
    notice.className='download-notice '+state;
    notice.replaceChildren();
    const icon=document.createElement('span');
    icon.className='download-notice-icon';
    icon.setAttribute('aria-hidden','true');
    if (state==='success') {
      icon.innerHTML='<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="10"/><path d="m7.5 12 3 3 6-6"/></svg>';
    } else if(state==='busy') icon.classList.add('notice-spinner');
    else icon.textContent=state==='error'?'!':'−';
    const text=document.createElement('span');
    text.textContent=title;
    notice.append(icon,text);
    requestAnimationFrame(()=>notice.classList.add('visible'));
    if(state!=='busy') timer=setTimeout(()=>notice.classList.remove('visible'),state==='error'?4200:2900);
  };
})();
