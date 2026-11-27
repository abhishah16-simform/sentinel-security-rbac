(function () {
  const form = document.getElementById('signup-form');
  const message = document.getElementById('message');
  handleForm(form, message, async function (data) {
    const body = await Sentinel.postJson('/v1/auth/signup', {
      firstName: data.get('firstName'),
      lastName: data.get('lastName'),
      email: data.get('email'),
      password: data.get('password'),
    });
    form.reset();
    showMessage(message, body.message, 'success');
  });
})();
