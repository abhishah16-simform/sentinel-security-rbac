(function () {
  const message = document.getElementById('message');
  const form = document.getElementById('signup-form');
  const subtitle = document.getElementById('subtitle');
  const token = new URLSearchParams(window.location.hash.slice(1)).get('token');
  // Drop the token from the address bar and history once it has been read.
  history.replaceState(null, '', window.location.pathname);

  if (!token) {
    subtitle.textContent = 'This page needs the link from your Invitation email.';
    return;
  }

  handleForm(form, message, async function (data) {
    const joined = await Sentinel.postJson('/v1/invitations/signup', {
      token: token,
      firstName: data.get('firstName'),
      lastName: data.get('lastName'),
      password: data.get('password'),
    });
    form.hidden = true;
    document.getElementById('account-hint').hidden = true;
    subtitle.textContent = 'Your account is ready and you are a member of ' + joined.tenantName + '.';
    showMessage(message, 'Log in to start working in ' + joined.tenantName + '.', 'success');
    document.getElementById('login-link').hidden = false;
    const login = document.querySelector('#login-link a');
    login.textContent = 'Log in';
    login.href = '/login.html';
  });

  Sentinel.postJson('/v1/invitations/preview', { token: token })
    .then(function (invitation) {
      const from = invitation.invitedByName ? invitation.invitedByName + ' invited' : 'You are invited';
      document.getElementById('title').textContent = 'Join ' + invitation.tenantName;
      if (invitation.hasAccount) {
        subtitle.textContent =
          from + ' ' + invitation.email + ' to join ' + invitation.tenantName + '. That email already has an account.';
        document.getElementById('login-link').hidden = false;
        document.getElementById('account-hint').hidden = true;
        return;
      }
      subtitle.textContent = from + ' you to join ' + invitation.tenantName + '. Create your account to accept.';
      document.getElementById('email').value = invitation.email;
      form.hidden = false;
    })
    .catch(function (error) {
      subtitle.textContent = 'This link can no longer be used.';
      showMessage(message, error.message, 'error');
    });
})();
