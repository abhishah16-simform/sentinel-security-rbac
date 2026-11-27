(function () {
  const form = document.getElementById('request-form');
  const message = document.getElementById('message');
  handleForm(form, message, async function (data) {
    const body = await Sentinel.postJson('/v1/auth/password-reset', { email: data.get('email') });
    form.hidden = true;
    showMessage(message, body.message, 'success');
  });
})();
