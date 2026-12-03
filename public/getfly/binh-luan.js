(() => {
  function attachToGetflyComment() {
    if (location.protocol !== 'https:' || !location.hostname.endsWith('.getflycrm.com') ||
        !/^#\/tasks\/?(?:\?|$)/.test(location.hash) || !/[?;&]task_id=\d+(?:[;&]|$)/.test(location.hash)) {
      alert('Mở chi tiết công việc trên Getfly rồi bấm lại dấu trang.');
      return;
    }

    const visible = element => element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden';
    const dialogs = [...document.querySelectorAll('.modal-content')].filter(visible);
    const modal = dialogs.length === 1 && dialogs[0];
    const sends = modal && [...modal.querySelectorAll('button, [role="button"], a, input[type="submit"]')]
      .filter(el => visible(el) && (el.value || el.textContent).trim() === 'Gửi');
    if (!sends || sends.length !== 1) {
      alert('Chưa xác định được ô bình luận. Hãy mở một công việc có nút Gửi.');
      return;
    }

    // Find the smallest shared container of the comment editor and its send button.
    for (let box = sends[0].parentElement; box && box !== modal; box = box.parentElement) {
      const editors = [...box.querySelectorAll('[contenteditable="true"], textarea, iframe.tox-edit-area__iframe, iframe.cke_wysiwyg_frame')].filter(visible);
      if (editors.length !== 1) continue;
      const editor = editors[0];
      const clips = [...box.querySelectorAll('.fa-paperclip, [data-icon="paperclip"], [title="Đính kèm file"], [aria-label="Đính kèm file"]')].filter(visible);
      const controls = [...new Set(clips.map(el => el.closest('label, button, a, [role="button"]') || el))];
      const files = box.querySelectorAll('input[type="file"]:not(:disabled)');
      const picker = controls.length === 1 ? controls[0] : files.length === 1 ? files[0] : null;
      if (picker) {
        editor.scrollIntoView({ block: 'center' });
        editor.focus();
        picker.click();
        return;
      }
    }
    alert('Chưa tìm được nút đính kèm của ô bình luận. Bạn có thể chọn biểu tượng kẹp giấy dưới ô nhập.');
  }

  const installLink = document.getElementById('install-comment-bookmark');
  if (installLink) {
    installLink.href = 'javascript:' + encodeURIComponent('(' + attachToGetflyComment.toString() + ')()');
    installLink.onclick = event => {
      event.preventDefault();
      document.getElementById('install-help').textContent = 'Kéo nút 📎 Bình luận lên thanh dấu trang của trình duyệt.';
    };
  } else {
    attachToGetflyComment();
  }
})();
