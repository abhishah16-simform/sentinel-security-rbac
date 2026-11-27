(function () {
  const message = document.getElementById('message');
  const codeForm = document.getElementById('code-form');
  const resetForm = document.getElementById('reset-form');
  // Keep the token in memory and drop it from the address bar and history.
  const token = new URLSearchParams(window.location.hash.slice(1)).get('token');
  history.replaceState(null, '', window.location.pathname);

  if (!token) {
    showMessage(message, 'This page needs the link from your reset email. Ask for a new one from "Forgot your password?".', 'error');
    return;
  }
  codeForm.hidden = false;

  async function sendCode() {
    const body = await Sentinel.postJson('/v1/auth/password-reset/code', { token: token });
    showMessage(message, body.message, 'success');
  }

  handleForm(codeForm, message, async function () {
    await sendCode();
    codeForm.hidden = true;
    resetForm.hidden = false;
    resetForm.elements.code.focus();
  });

  document.getElementById('resend').addEventListener('click', function () {
    sendCode().catch(function (error) {
      showMessage(message, error.message, 'error');
    });
  });

  handleForm(resetForm, message, async function (data) {
    if (data.get('password') !== data.get('confirm')) throw new Error('The two passwords do not match.');
    const body = await Sentinel.postJson('/v1/auth/password-reset/complete', {
      token: token,
      code: data.get('code'),
      password: data.get('password'),
    });
    resetForm.hidden = true;
    showMessage(message, body.message, 'success');
    document.getElementById('login-link').textContent = 'Log in';
  });
})();
