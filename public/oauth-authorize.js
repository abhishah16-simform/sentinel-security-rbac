// Sentinel's hosted page for the OAuth Authorization Code flow: log in (with MFA), pick a Tenant
// that uses the Application, then consent. The session is the refresh cookie; every step posts the
// original authorization request back, and the server validates it again each time.
(function () {
  const request = window.location.search.slice(1);
  const message = document.getElementById('message');
  const title = document.getElementById('title');
  const subtitle = document.getElementById('subtitle');
  const loginForm = document.getElementById('login-form');
  const mfaForm = document.getElementById('mfa-form');
  const tenantStep = document.getElementById('tenant-step');
  const consentStep = document.getElementById('consent-step');
  const sections = [loginForm, mfaForm, tenantStep, consentStep, document.getElementById('forgot-link')];
  let mfaToken = null;

  function showOnly(visible) {
    sections.forEach(function (section) {
      section.hidden = visible.indexOf(section) === -1;
    });
    message.hidden = true;
  }

  function fail(text) {
    showOnly([]);
    title.textContent = "Can't continue";
    subtitle.textContent = 'Go back to the Application and try again.';
    showMessage(message, text, 'error');
  }

  function initials(name) {
    return name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(function (word) {
        return word[0].toUpperCase();
      })
      .join('');
  }

  function showLogin(applicationName) {
    showOnly([loginForm, sections[4]]);
    title.textContent = 'Log in';
    subtitle.textContent = applicationName
      ? 'Log in with your SENTINEL account to continue to ' + applicationName + '.'
      : 'Log in with your SENTINEL account to continue.';
    loginForm.elements.email.focus();
  }

  function showTenants(result) {
    if (result.tenants.length === 1) return next(result.tenants[0].tenantId);
    showOnly([tenantStep]);
    title.textContent = 'Choose a Tenant';
    if (result.tenants.length === 0) {
      subtitle.textContent = 'None of your Tenants uses ' + result.applicationName + '. Ask a Tenant Admin to enable it.';
      tenantStep.hidden = true;
      return;
    }
    subtitle.textContent = 'Which Tenant are you using ' + result.applicationName + ' for?';
    const list = document.getElementById('tenant-list');
    list.replaceChildren.apply(
      list,
      result.tenants.map(function (tenant) {
        const li = document.createElement('li');
        const info = document.createElement('span');
        info.className = 'tenant';
        const avatar = document.createElement('span');
        avatar.className = 'tenant-avatar';
        avatar.textContent = initials(tenant.tenantName);
        const name = document.createElement('strong');
        name.textContent = tenant.tenantName;
        info.append(avatar, name);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'secondary small';
        button.textContent = 'Continue';
        button.addEventListener('click', function () {
          button.disabled = true;
          next(tenant.tenantId).finally(function () {
            button.disabled = false;
          });
        });
        li.append(info, button);
        return li;
      }),
    );
  }

  function showConsent(result) {
    showOnly([consentStep]);
    title.textContent = 'Allow ' + result.applicationName + '?';
    subtitle.textContent = result.applicationName + ' wants to use your SENTINEL account in ' + result.tenantName + ' to:';
    const list = document.getElementById('scope-list');
    list.replaceChildren.apply(
      list,
      result.scopes.map(function (scope) {
        const li = document.createElement('li');
        li.textContent = scope;
        return li;
      }),
    );
  }

  // Posts the request (and the Tenant, once picked) and shows whatever step the server answers with.
  async function next(tenantId) {
    let result;
    try {
      result = await Sentinel.postJson('/v1/auth/refresh/oauth/authorize', { request: request, tenantId: tenantId });
    } catch (error) {
      if (error.status === 401) return showLogin();
      if (error.status === 403) return showMessage(message, error.message, 'error');
      return fail(error.message);
    }
    if (result.step === 'redirect') return window.location.assign(result.redirect);
    if (result.step === 'choose-tenant') return showTenants(result);
    if (result.step === 'consent') return showConsent(result);
  }

  handleForm(loginForm, message, async function (data) {
    const pending = await Sentinel.login(data.get('email'), data.get('password'));
    if (!pending) return next();
    mfaToken = pending.mfaToken;
    showOnly([mfaForm]);
    mfaForm.elements.code.focus();
  });

  handleForm(mfaForm, message, async function (data) {
    try {
      await Sentinel.completeMfa(mfaToken, data.get('code'));
    } catch (error) {
      // 401: this login attempt expired, so start again from the password.
      if (error.status === 401) {
        mfaForm.reset();
        showOnly([loginForm, sections[4]]);
      }
      throw error;
    }
    await next();
  });

  document.getElementById('resend-code').addEventListener('click', async function () {
    try {
      const body = await Sentinel.postJson('/v1/auth/login/mfa/resend', { mfaToken: mfaToken });
      showMessage(message, body.message, 'success');
    } catch (error) {
      showMessage(message, error.message, 'error');
    }
  });

  next();
})();
