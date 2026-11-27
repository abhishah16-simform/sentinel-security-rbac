// Tenant Admin console: the access-by-Membership report. Everything one member can do now, across
// all their active Roles, grouped by Application, with deny-wins overrides marked.
(function () {
  const message = document.getElementById('message');
  const select = document.getElementById('member');
  const params = new URLSearchParams(window.location.search);
  let me = null;

  function block(title, text, showLink) {
    document.getElementById('loading').hidden = true;
    document.getElementById('console').hidden = true;
    document.getElementById('blocked-title').textContent = title;
    document.getElementById('blocked-text').textContent = text;
    document.getElementById('blocked-link').hidden = !showLink;
    document.getElementById('blocked').hidden = false;
  }

  function cell(content, className) {
    const td = document.createElement('td');
    if (className) td.className = className;
    if (content instanceof Node) td.append(content);
    else td.textContent = content;
    return td;
  }

  function badge(text, kind) {
    const span = document.createElement('span');
    span.className = 'badge ' + kind;
    span.textContent = text;
    return span;
  }

  function memberName(member) {
    return Shell.fullName(member) || member.email;
  }

  function when(value) {
    return value ? new Date(value).toLocaleString() : 'Never';
  }

  function roleLink(role) {
    const link = document.createElement('a');
    link.href = '/role.html?id=' + encodeURIComponent(role.id);
    link.textContent = role.name;
    return link;
  }

  // Follows a paginated list to its end.
  async function all(path) {
    const items = [];
    let cursor = null;
    do {
      const page = await Sentinel.api(path + '?limit=200' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
      items.push.apply(items, page.items);
      cursor = page.nextCursor;
    } while (cursor);
    return items;
  }

  function table(headings, rows) {
    const wrap = document.createElement('div');
    wrap.className = 'table-wrap';
    const element = document.createElement('table');
    element.className = 'data-table';
    const head = document.createElement('thead');
    const headRow = document.createElement('tr');
    headings.forEach(function (title) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = title;
      headRow.append(th);
    });
    head.append(headRow);
    const body = document.createElement('tbody');
    body.append.apply(body, rows);
    element.append(head, body);
    wrap.append(element);
    return wrap;
  }

  function assignmentRow(assignment) {
    const application = document.createElement('span');
    application.append(assignment.application.name);
    if (!assignment.application.enabled) application.append(' ', badge('Disabled', 'warn'));
    const assigned = document.createElement('div');
    assigned.className = 'event-type';
    assigned.append(new Date(assignment.createdAt).toLocaleDateString());
    if (assignment.assignedByName) {
      const by = document.createElement('small');
      by.textContent = 'by ' + assignment.assignedByName;
      assigned.append(by);
    }
    const tr = document.createElement('tr');
    tr.append(
      cell(assignment.role.id ? roleLink(assignment.role) : assignment.role.name, 'nowrap'),
      cell(application),
      cell(when(assignment.expiresAt), 'nowrap'),
      cell(assigned, 'nowrap'),
    );
    return tr;
  }

  function permissionRow(permission) {
    const effect = document.createElement('span');
    effect.append(badge(permission.inverted ? 'Deny' : 'Allow', permission.inverted ? 'bad' : 'ok'));
    if (permission.overriddenByDeny) {
      const overridden = badge('Overridden', 'warn');
      overridden.title = 'A Deny Rule without a Condition for the same Action always wins over this allow.';
      effect.append(' ', overridden);
    }
    const target = document.createElement('span');
    target.textContent = permission.action + ' · ' + permission.resourceType;
    if (permission.deprecated) target.append(' ', badge('Deprecated', 'warn'));
    const condition = document.createElement('code');
    condition.className = 'mono condition';
    condition.textContent = permission.conditions ? JSON.stringify(permission.conditions) : 'Every resource';
    const tr = document.createElement('tr');
    tr.append(
      cell(effect, 'nowrap'),
      cell(target, 'nowrap'),
      cell(condition),
      cell(roleLink(permission.role), 'nowrap'),
      cell(when(permission.expiresAt), 'nowrap'),
    );
    return tr;
  }

  function applicationCard(application) {
    const section = document.createElement('section');
    section.className = 'card';
    const header = document.createElement('div');
    header.className = 'card-header';
    const text = document.createElement('div');
    const title = document.createElement('h2');
    title.textContent = application.name;
    if (!application.enabled) title.append(' ', badge('Disabled', 'warn'));
    const allows = application.permissions.filter(function (permission) {
      return !permission.inverted && !permission.overriddenByDeny;
    }).length;
    const denies = application.permissions.filter(function (permission) {
      return permission.inverted;
    }).length;
    const summary = document.createElement('p');
    summary.textContent = application.enabled
      ? allows + (allows === 1 ? ' allow' : ' allows') + ' in effect, ' + denies + (denies === 1 ? ' deny' : ' denies') + '. A deny always wins over an allow.'
      : 'Disabled in this Tenant: every Access Check for it is denied until it is enabled again.';
    text.append(title, summary);
    const tile = document.createElement('span');
    tile.className = 'icon-tile';
    tile.innerHTML = '<i data-icon="grid"></i>';
    header.append(text, tile);
    section.append(header, table(['Effect', 'Action · Resource Type', 'Condition', 'Role', 'Expires'], application.permissions.map(permissionRow)));
    Icons.hydrate(section);
    return section;
  }

  async function show() {
    const membershipId = select.value;
    const url = new URL(window.location.href);
    if (membershipId) url.searchParams.set('membership', membershipId);
    else url.searchParams.delete('membership');
    window.history.replaceState(null, '', url);

    const roles = document.getElementById('roles');
    const applications = document.getElementById('applications');
    const subtitle = document.getElementById('member-subtitle');
    if (!membershipId) {
      roles.hidden = true;
      applications.replaceChildren();
      subtitle.textContent = 'Choose a member to see their access.';
      return;
    }
    const report = await Sentinel.api('/v1/tenants/current/memberships/' + encodeURIComponent(membershipId) + '/effective-permissions');
    const roleCount = report.assignments.length;
    subtitle.textContent =
      memberName(report.member) + ' (' + report.member.email + ') holds ' + roleCount + (roleCount === 1 ? ' active Role' : ' active Roles') +
      ' in ' + report.applications.length + (report.applications.length === 1 ? ' Application' : ' Applications') +
      ', as of ' + new Date(report.asOf).toLocaleString() + '.' +
      (report.isTenantAdmin ? ' They are a Tenant Admin: that gives console access only, not Application Permissions.' : '');

    document.getElementById('manage-link').href = '/role-assignments.html?membership=' + encodeURIComponent(membershipId);
    document.getElementById('roles-rows').replaceChildren.apply(document.getElementById('roles-rows'), report.assignments.map(assignmentRow));
    document.getElementById('roles-table').hidden = roleCount === 0;
    document.getElementById('roles-empty').hidden = roleCount > 0;
    roles.hidden = false;
    applications.replaceChildren.apply(applications, report.applications.map(applicationCard));
  }

  select.addEventListener('change', function () {
    show().catch(function (error) {
      showMessage(message, error.message, 'error');
    });
  });

  async function load() {
    if (!(await Sentinel.resume())) {
      window.location.href = '/login.html';
      return;
    }
    me = await Sentinel.api('/v1/me');
    Shell.setUser(me);
    if (!Sentinel.claims().tid) {
      Shell.setTenant(null);
      block('No Active Tenant', 'Reports belong to a Tenant. Choose one first.', true);
      return;
    }
    const tenant = await Sentinel.api('/v1/tenants/current');
    Shell.setTenant(tenant);
    if (!tenant.isTenantAdmin) {
      block('Tenant Admins only', 'Only Tenant Admins can see what members of ' + tenant.tenantName + ' can do.', false);
      return;
    }
    const members = await all('/v1/tenants/current/memberships');
    members.forEach(function (member) {
      const option = document.createElement('option');
      option.value = member.membershipId;
      option.textContent = memberName(member) + (member.userId === me.id ? ' (you)' : '') + ' · ' + member.email;
      select.append(option);
    });
    const wanted = params.get('membership');
    if (wanted && members.some(function (member) {
        return member.membershipId === wanted;
      })) {
      select.value = wanted;
    }
    await show();
    document.getElementById('loading').hidden = true;
    document.getElementById('console').hidden = false;
  }

  load().catch(function (error) {
    block('Could not load the report', error.message, false);
  });
})();
