(function () {
  const message = document.getElementById('message');
  const loginForm = document.getElementById('login-form');
  const mfaForm = document.getElementById('mfa-form');
  let mfaToken = null;

  // Pages a link may ask to land on after login (?next=...). A fixed list, so it can't redirect elsewhere.
  const NEXT_PAGES = { invitations: '/invitations.html' };
  const next = NEXT_PAGES[new URLSearchParams(window.location.search).get('next')] || null;

  // One Tenant: go straight into it, unless it is suspended (switching in is refused), when the
  // Tenant picker says so. Several: let the User pick. None: home offers to create one.
  async function enter() {
    const tenants = (await Sentinel.api('/v1/tenants')).items;
    if (tenants.length === 1 && !tenants[0].suspended) {
      await Sentinel.switchTenant(tenants[0].tenantId);
      window.location.href = next || '/';
    } else {
      window.location.href = next || (tenants.length > 0 ? '/tenants.html' : '/');
    }
  }

  handleForm(loginForm, message, async function (data) {
    const pending = await Sentinel.login(data.get('email'), data.get('password'));
    if (!pending) return enter();
    mfaToken = pending.mfaToken;
    loginForm.hidden = true;
    mfaForm.hidden = false;
    mfaForm.elements.code.focus();
  });

  handleForm(mfaForm, message, async function (data) {
    try {
      await Sentinel.completeMfa(mfaToken, data.get('code'));
    } catch (error) {
      // 401: this login attempt expired, so start again from the password.
      if (error.status === 401) {
        mfaForm.reset();
        mfaForm.hidden = true;
        loginForm.hidden = false;
      }
      throw error;
    }
    await enter();
  });

  document.getElementById('resend-code').addEventListener('click', async function () {
    try {
      const body = await Sentinel.postJson('/v1/auth/login/mfa/resend', { mfaToken: mfaToken });
      showMessage(message, body.message, 'success');
    } catch (error) {
      showMessage(message, error.message, 'error');
    }
  });
})();
