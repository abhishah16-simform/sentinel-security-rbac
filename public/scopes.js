// The Scopes a Platform Admin can allow an Application, as a group of checkboxes.
(function () {
  const SCOPES = [
    { name: 'openid', label: 'Log Users in with OpenID Connect' },
    { name: 'profile', label: "The User's name" },
    { name: 'email', label: "The User's email address" },
    { name: 'offline_access', label: 'Refresh tokens' },
    { name: 'access-check', label: 'Access Checks with an Application token' },
    { name: 'resources:write', label: 'Registered Resources with an Application token' },
  ];

  window.ScopePicker = {
    // Fills container with one checkbox per Scope (named "allowedScopes"), ticking those in selected.
    render(container, selected) {
      const items = SCOPES.map(function (scope) {
        const label = document.createElement('label');
        label.className = 'check';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.name = 'allowedScopes';
        input.value = scope.name;
        input.checked = selected.indexOf(scope.name) !== -1;
        const name = document.createElement('span');
        name.className = 'mono';
        name.textContent = scope.name;
        const text = document.createElement('span');
        text.className = 'hint';
        text.textContent = scope.label;
        label.append(input, name, text);
        return label;
      });
      container.replaceChildren.apply(container, items);
    },
    // The ticked Scopes in a form's data.
    selected(data) {
      return data.getAll('allowedScopes').map(String);
    },
  };
})();
