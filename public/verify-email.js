(function () {
  const message = document.getElementById('message');
  const resendForm = document.getElementById('resend-form');
  const token = new URLSearchParams(window.location.hash.slice(1)).get('token');
  // Drop the token from the address bar and history once it has been read.
  history.replaceState(null, '', window.location.pathname);

  function offerResend(text) {
    showMessage(message, text, 'error');
    resendForm.hidden = false;
  }

  handleForm(resendForm, message, async function (data) {
    const body = await Sentinel.postJson('/v1/auth/resend-verification', { email: data.get('email') });
    resendForm.hidden = true;
    showMessage(message, body.message, 'success');
  });

  if (!token) {
    offerResend('This page needs the link from your verification email.');
    return;
  }
  Sentinel.postJson('/v1/auth/verify-email', { token: token })
    .then(function (body) {
      showMessage(message, body.message + ' You can now log in.', 'success');
    })
    .catch(function (error) {
      offerResend(error.message);
    });
})();
