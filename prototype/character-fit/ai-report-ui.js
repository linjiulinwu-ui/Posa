(() => {
  const copy = {
    'zh-CN': ['举报 AI 回复','将向 Posa 发送下方摘录、举报原因和应用版本。请先检查摘录中是否有个人信息。','举报原因','冒犯性内容','不安全的建议','其他','发送举报','关闭','已收到举报。','暂未确认收到，可重试。','此版本尚未配置举报接收服务。'],
    'zh-TW': ['檢舉 AI 回覆','將向 Posa 傳送下方摘錄、檢舉原因和應用程式版本。請先檢查摘錄是否含個人資訊。','檢舉原因','冒犯性內容','不安全的建議','其他','送出檢舉','關閉','已收到檢舉。','尚未確認收到，可重試。','此版本尚未設定檢舉接收服務。'],
    en: ['Report AI reply','Posa will receive the excerpt below, your reason and the app version. Check the excerpt for personal information before sending.','Reason','Offensive content','Unsafe advice','Other','Send report','Close','Report received.','Receipt not confirmed. You can retry.','Reporting is not configured in this build.'],
    ja: ['AI の返信を報告','下の抜粋、報告理由、アプリのバージョンを Posa に送信します。個人情報が含まれていないか確認してください。','報告理由','不快な内容','危険な助言','その他','報告を送信','閉じる','報告を受け付けました。','受信を確認できませんでした。再試行できます。','このビルドでは報告先が設定されていません。'],
    es: ['Denunciar respuesta de IA','Posa recibirá el fragmento de abajo, el motivo y la versión de la app. Revisa si el fragmento contiene datos personales.','Motivo','Contenido ofensivo','Consejo inseguro','Otro','Enviar denuncia','Cerrar','Denuncia recibida.','No se confirmó la recepción. Puedes reintentar.','Esta versión no tiene un servicio de recepción configurado.'],
    fr: ['Signaler la réponse de l’IA','Posa recevra l’extrait ci-dessous, le motif et la version de l’application. Vérifiez si l’extrait contient des données personnelles.','Motif','Contenu offensant','Conseil dangereux','Autre','Envoyer le signalement','Fermer','Signalement reçu.','Réception non confirmée. Vous pouvez réessayer.','Le service de signalement n’est pas configuré dans cette version.'],
    ko: ['AI 답변 신고','아래 발췌문과 신고 이유, 앱 버전이 Posa에 전송됩니다. 발췌문에 개인정보가 있는지 확인하세요.','신고 이유','불쾌감을 주는 내용','안전하지 않은 조언','기타','신고 보내기','닫기','신고가 접수되었습니다.','접수가 확인되지 않았습니다. 다시 시도할 수 있습니다.','이 버전에는 신고 접수 서비스가 설정되어 있지 않습니다.'],
    de: ['KI-Antwort melden','Posa erhält den Auszug unten, den Grund und die App-Version. Prüfe den Auszug vor dem Senden auf persönliche Daten.','Grund','Anstößiger Inhalt','Unsicherer Rat','Sonstiges','Meldung senden','Schließen','Meldung erhalten.','Der Empfang ist unbestätigt. Du kannst es erneut versuchen.','In diesem Build ist kein Meldedienst eingerichtet.'],
    'pt-BR': ['Denunciar resposta da IA','O Posa receberá o trecho abaixo, o motivo e a versão do app. Verifique se há dados pessoais no trecho.','Motivo','Conteúdo ofensivo','Orientação insegura','Outro','Enviar denúncia','Fechar','Denúncia recebida.','Recebimento não confirmado. Você pode tentar novamente.','O serviço de denúncias não está configurado nesta versão.'],
    ru: ['Пожаловаться на ответ ИИ','Posa получит отрывок ниже, причину жалобы и версию приложения. Перед отправкой проверьте, нет ли в отрывке личных данных.','Причина','Оскорбительный контент','Небезопасный совет','Другое','Отправить жалобу','Закрыть','Жалоба получена.','Получение не подтверждено. Можно повторить попытку.','В этой сборке приём жалоб не настроен.'],
    it: ['Segnala la risposta dell’IA','Posa riceverà l’estratto qui sotto, il motivo e la versione dell’app. Prima di inviare, controlla se l’estratto contiene dati personali.','Motivo','Contenuto offensivo','Consiglio non sicuro','Altro','Invia la segnalazione','Chiudi','Segnalazione ricevuta.','Ricezione non confermata. Puoi riprovare.','Il servizio di segnalazione non è configurato in questa versione.'],
  };
  const labels = () => copy[window.POSA_I18N?.current()] || copy.en;

  function element(tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  }

  async function reportRequest(body, timeout) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      return await window.POSA_DEVICE.backend('/api/ai-report', body, { signal: controller.signal });
    } finally { clearTimeout(timer); }
  }

  function attach(row) {
    const excerpt = Array.from(row.textContent.trim()).slice(0, 1000).join('');
    if (!excerpt) return;
    const button = element('button', labels()[0]);
    button.type = 'button';
    button.className = 'ghost ai-report-open';
    const retries = new Map();
    button.onclick = async () => {
      if (document.querySelector('dialog.ai-report[open]')) return;
      const [title, description, reason, offensive, unsafe, other, send, close, received, retry, unavailable] = labels();
      const dialog = element('dialog');
      dialog.className = 'ai-report';
      dialog.setAttribute('aria-label', title);
      const heading = element('h2', title);
      const preview = element('blockquote', excerpt);
      const field = element('label', reason);
      const select = element('select');
      for (const [value, label] of [['offensive', offensive], ['unsafe', unsafe], ['other', other]]) {
        const option = element('option', label);
        option.value = value;
        select.append(option);
      }
      field.append(select);
      const status = element('p');
      status.setAttribute('role', 'status');
      const submit = element('button', send);
      const done = element('button', close);
      submit.type = done.type = 'button';
      submit.disabled = true;
      let sending = false;
      done.onclick = () => dialog.close();
      dialog.addEventListener('cancel', event => { if (sending) event.preventDefault(); });
      dialog.addEventListener('close', () => {
        dialog.remove();
        if (!button.disabled) button.focus();
        else { row.tabIndex = -1; row.focus(); }
      }, { once: true });
      dialog.append(heading, element('p', description), preview, field, status, submit, done);
      document.body.append(dialog);
      dialog.showModal();

      submit.onclick = async () => {
        const value = select.value;
        let id = retries.get(value);
        if (!id) { id = crypto.randomUUID(); retries.set(value, id); }
        sending = true;
        submit.disabled = done.disabled = select.disabled = true;
        status.textContent = '';
        try {
          const result = await reportRequest({
            id, reason: value, excerpt, version: window.POSA_RELEASE.version,
          }, 18000);
          if (result?.receipt !== id) throw Error('Report receipt mismatch');
          status.textContent = received;
          button.disabled = true;
          button.textContent = received;
        } catch {
          status.textContent = retry;
          submit.disabled = select.disabled = false;
        } finally {
          sending = false;
          done.disabled = false;
          (button.disabled ? done : submit).focus();
        }
      };
      try {
        const result = await reportRequest(undefined, 5000);
        if (!result?.available) throw Error('Reporting unavailable');
        submit.disabled = false;
      } catch {
        status.textContent = unavailable;
      }
    };
    row.append(button);
  }
  window.POSA_AI_REPORT = { attach, closeActive: () => {
    const dialog = document.querySelector('dialog.ai-report[open]');
    if (!dialog) return false;
    if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
    return true;
  } };
})();
