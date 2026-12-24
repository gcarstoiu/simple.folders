/* simple.folders - the stack editor: Edit stack, New stack, Delete stack.
 * Copyright (C) 2026  gcarstoiu
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License version 2, as published
 * by the Free Software Foundation.
 *
 * Two columns, as the folder editor:
 *
 *   left   name, description, icon and colour, WebUI address
 *   right  the stack's compose file, its .env, and each service's labels
 *          (icon, WebUI, shell) as Compose Manager writes them, to its
 *          override file
 *
 * Every file and setting is read and written through Compose Manager's own
 * endpoints, so its checks and locks apply. Git sources, extra compose
 * files, profiles and credentials stay in Compose Manager's own editor,
 * which the footer opens.
 *
 * The colour and icon are kept by Simple Folders (stacks.json), with Plus
 * a picture from the web is also written to its icon_url. The WebUI is
 * Plus's webui_url; the original has none, so it is kept here too.
 */
(function (root) {
  'use strict';

  var SF = root.SimpleFolders = root.SimpleFolders || {};
  var U = SF.util;
  var C = SF.compose = SF.compose || {};
  var E = C.editor = {};

  var GLYPHS = [
    ['folder', 'Folder'], ['media', 'Media'], ['documents', 'Documents'], ['home', 'Home'],
    ['ai', 'Compute'], ['databases', 'Databases'], ['cloud', 'Cloud'], ['security', 'Security'],
    ['network', 'Network'], ['photos', 'Photos'], ['music', 'Music'], ['monitoring', 'Monitoring'],
    ['passwords', 'Passwords'], ['games', 'Games']
  ];
  var COLORS = ['slate', 'blue', 'teal', 'green', 'orange', 'violet', 'rose', 'amber'];
  var SHELLS = ['', 'bash', 'sh', 'ash', 'zsh'];

  var LABEL = {
    managed: 'net.unraid.docker.managed', icon: 'net.unraid.docker.icon',
    webui: 'net.unraid.docker.webui', shell: 'net.unraid.docker.shell'
  };

  function A() { return C.actions; }
  function S() { return C.store; }
  function yaml() { return root.jsyaml || null; }

  /* ---------------------------------------------------------------------
   * Open
   * ------------------------------------------------------------------- */
  E.open = function (stack, opts) {
    opts = opts || {};
    var creating = !stack;
    var plus = S().plus();
    var exec = A().exec, json = A().json, q = A().q;

    var draft = {
      name: stack ? stack.name : '',
      description: stack ? stack.description || '' : '',
      color: stack ? stack.color || 'slate' : 'slate',
      /* Its own icon; else Plus's picture, kept as long as no other is
       * picked here; else the folder glyph. */
      icon: stack && stack.ownIcon ? JSON.parse(JSON.stringify(stack.ownIcon))
        : stack && stack.icon && stack.icon.type === 'url' ? { type: 'url', url: stack.icon.url }
        : { type: 'glyph', key: 'folder' },
      webui: stack ? stack.webuiRaw || '' : '',
      compose: creating ? 'services:\n' : '',
      env: '',
      override: '',
      labels: {}
    };
    var loaded = { compose: draft.compose, env: '', labels: '{}', webui: draft.webui };
    var settings = null;
    var composeName = 'compose.yaml', envName = '.env';
    var tab = opts.service ? 'labels' : 'compose';
    var refs = {};
    var entry;

    /* ---- preview ---- */
    var preview = U.el('div.sf-ed-preview.sf-cm-preview');
    function drawPreview() {
      U.clear(preview);
      var members = stack ? S().members(stack) : [];
      var strip = U.el('div.sf-strip');
      members.forEach(function (ct) { strip.appendChild(U.el('span.sf-strip-btn', null, [SF.render.containerTile(ct, 'sf-strip-tile')])); });
      preview.appendChild(U.el('div.sf-ed-preview-row', { 'data-color': draft.color }, [
        U.el('span.sf-folder-icon', null, [iconNode()]),
        U.el('div.sf-folder-text', null, [
          U.el('div.sf-folder-line1', null, [U.el('span.sf-folder-name', { text: draft.name || 'New stack' })]),
          U.el('div.sf-folder-sub', { text: [firstLine(draft.description), U.plural(members.length, 'container')].filter(Boolean).join(' · ') })
        ]),
        strip
      ]));
    }
    function iconNode() {
      if (draft.icon.type === 'web' && draft.icon.localFile) {
        return U.el('img.sf-folder-img', { src: SF.config.base + '/include/Icons.php?file=' + encodeURIComponent(draft.icon.localFile), alt: '' });
      }
      if (draft.icon.type === 'container') {
        var ct = S().container(draft.icon.name);
        if (ct) return SF.render.containerTile(ct, 'sf-folder-img');
      }
      if (draft.icon.type === 'url') return U.el('img.sf-folder-img', { src: draft.icon.url, alt: '' });
      return U.glyph(draft.icon.key || 'folder', 'sf-folder-glyph');
    }

    function field(label, children, id) {
      return U.el('div.sf-ed-field', null, [
        U.el('div.sf-ed-label-row', null, [U.el('label.sf-ed-label', { for: id || null, text: label })]),
        U.el('div.sf-ed-control', null, children)
      ]);
    }

    /* ---- left: name, description, icon, WebUI ---- */
    var nameError = U.el('div.sf-ed-error', { role: 'alert', id: 'sf-cm-name-error' });
    var whereHint = U.el('div.sf-ed-hint.sf-mono');
    function drawWhere() {
      whereHint.textContent = stack ? stack.where
        : draft.name.trim() ? 'compose.manager/projects/' + folderFor(draft.name, plus) : 'compose.manager/projects/…';
    }
    var nameInput = U.el('input.sf-input', {
      type: 'text', id: 'sf-cm-name', value: draft.name, maxlength: '64', 'data-autofocus': '',
      'aria-describedby': 'sf-cm-name-error',
      onInput: function (e) { draft.name = e.target.value; nameError.textContent = ''; drawWhere(); drawPreview(); }
    });
    drawWhere();

    var descInput = U.el('input.sf-input', {
      type: 'text', id: 'sf-cm-desc', value: firstLine(draft.description) === draft.description ? draft.description : draft.description.replace(/\n+/g, ' · '),
      onInput: function (e) { draft.description = e.target.value; drawPreview(); }
    });

    var webInput = U.el('input.sf-input.sf-mono', {
      type: 'text', id: 'sf-cm-webui', value: draft.webui, placeholder: 'http://[IP]:[PORT:8080]/',
      onInput: function (e) { draft.webui = e.target.value.trim(); }
    });

    var left = U.el('div.sf-ed-col', null, [
      field('Stack name', [nameInput, whereHint, nameError], 'sf-cm-name'),
      field('Description', [descInput], 'sf-cm-desc'),
      iconField(),
      field('WebUI address', [webInput, U.el('div.sf-ed-hint', { text: 'Opened from the stack’s menu.' })], 'sf-cm-webui')
    ]);

    /* ---- icon: built-in, from the web, from a container; colour ---- */
    function iconField() {
      var iconTab = draft.icon.type === 'web' ? 'web' : draft.icon.type === 'container' ? 'container' : 'glyph';
      var panel = U.el('div.sf-ed-icon-panel');
      var tabs = U.el('div.sf-tabs', { role: 'tablist', 'aria-label': 'Icon source' });
      [['glyph', 'Built-in'], ['web', 'From the web'], ['container', 'From a container']].forEach(function (pair) {
        var b = U.el('button.sf-tab', {
          type: 'button', role: 'tab', 'aria-selected': String(iconTab === pair[0]),
          onClick: function () {
            iconTab = pair[0];
            Array.prototype.forEach.call(tabs.children, function (t) { t.setAttribute('aria-selected', String(t === b)); });
            drawPanel();
          }
        }, pair[1]);
        tabs.appendChild(b);
      });

      var swatches = U.el('div.sf-swatches', { role: 'group', 'aria-label': 'Colour' });
      COLORS.forEach(function (color) {
        swatches.appendChild(U.el('button.sf-swatch', {
          type: 'button', 'data-color': color, 'aria-label': color, 'aria-pressed': String(draft.color === color),
          onClick: function () {
            draft.color = color;
            Array.prototype.forEach.call(swatches.children, function (s) { s.setAttribute('aria-pressed', String(s.dataset.color === color)); });
            if (iconTab === 'glyph') drawPanel();
            drawPreview();
          }
        }));
      });

      function drawPanel() {
        U.clear(panel);
        if (iconTab === 'glyph') {
          var grid = U.el('div.sf-glyph-grid');
          GLYPHS.forEach(function (g) {
            grid.appendChild(U.el('button.sf-glyph-btn', {
              type: 'button', title: g[1], 'aria-label': g[1], 'data-color': draft.color,
              'aria-pressed': String(draft.icon.type === 'glyph' && draft.icon.key === g[0]),
              onClick: function () { draft.icon = { type: 'glyph', key: g[0] }; drawPanel(); drawPreview(); }
            }, [U.glyph(g[0], 'sf-glyph-sm')]));
          });
          panel.appendChild(grid);
        } else if (iconTab === 'web') {
          drawWeb(panel);
        } else {
          var members = stack ? S().members(stack) : [];
          if (!members.length) { panel.appendChild(U.el('div.sf-ed-hint', { text: 'Bring the stack up first; then pick one of its containers here.' })); return; }
          var cards = U.el('div.sf-ct-grid');
          members.forEach(function (ct) {
            cards.appendChild(U.el('button.sf-ct-card', {
              type: 'button', 'aria-label': 'Use ' + ct.name + '’s icon',
              'aria-pressed': String(draft.icon.type === 'container' && draft.icon.name === ct.name),
              onClick: function () { draft.icon = { type: 'container', name: ct.name }; drawPanel(); drawPreview(); }
            }, [SF.render.containerTile(ct, 'sf-ct-tile'), U.el('span.sf-ct-card-name', { text: ct.name })]));
          });
          panel.appendChild(cards);
        }
      }

      function drawWeb(box) {
        var results = U.el('div.sf-icon-results');
        var search = U.el('input.sf-input', {
          type: 'search', value: draft.name, placeholder: 'Search icon libraries', 'aria-label': 'Search icon libraries',
          onInput: U.debounce(function (e) { find(e.target.value); }, 300)
        });
        var url = U.el('input.sf-input', { type: 'url', placeholder: 'https://…/icon.png', 'aria-label': 'Image URL' });
        var urlError = U.el('div.sf-ed-error', { role: 'alert' });
        var fetchBtn = U.el('button.sf-btn', {
          type: 'button',
          onClick: function () {
            urlError.textContent = '';
            fetchBtn.disabled = true;
            pick({ source: 'url', url: url.value })
              .catch(function (err) { urlError.textContent = err.message; })
              .then(function () { fetchBtn.disabled = false; });
          }
        }, 'Download');

        function find(query) {
          U.clear(results);
          if (!query) return;
          results.appendChild(U.el('div.sf-ed-hint', { text: 'Searching…' }));
          SF.api.searchIcons(query).then(function (res) {
            U.clear(results);
            var list = (res.results || []).filter(function (i) { return i.source !== 'generated'; });
            if (!list.length) results.appendChild(U.el('div.sf-ed-hint', { text: 'No icon named “' + query + '” in either library. Paste an image URL instead.' }));
            list.forEach(function (item) {
              results.appendChild(U.el('button.sf-icon-card', {
                type: 'button', title: item.file, 'aria-label': item.label + ': ' + item.file,
                onClick: function () { pick(item).catch(function (err) { SF.jobs.toast(err.message, 'error'); }); }
              }, [
                U.el('span.sf-icon-card-art', { 'data-source': item.source }, [
                  item.preview ? U.el('img', { src: item.preview, alt: '', loading: 'lazy' }) : U.el('span.sf-icon-card-letter', { text: (item.label || '?').charAt(0).toUpperCase() })
                ]),
                U.el('span.sf-icon-card-name', { text: item.label }),
                U.el('span.sf-icon-card-file', { text: item.file })
              ]));
            });
          }).catch(function (err) { U.clear(results).appendChild(U.el('div.sf-ed-error', { text: err.message })); });
        }

        function pick(item) {
          return SF.api.downloadIcon({ source: item.source, url: item.url, query: item.query }).then(function (res) {
            draft.icon = { type: 'web', localFile: res.file, url: item.url };
            drawPreview();
          });
        }

        box.appendChild(search);
        box.appendChild(results);
        box.appendChild(U.el('div.sf-ed-sub', { text: 'Or paste an image URL' }));
        box.appendChild(U.el('div.sf-ed-url-row', null, [url, fetchBtn]));
        box.appendChild(urlError);
        box.appendChild(U.el('div.sf-ed-hint', null, [
          'Icons from ',
          U.el('a', { href: 'https://github.com/homarr-labs/dashboard-icons', target: '_blank', rel: 'noopener', text: 'Dashboard Icons' }),
          ' (Apache-2.0) and ',
          U.el('a', { href: 'https://selfh.st/icons/', target: '_blank', rel: 'noopener', text: 'selfh.st/icons' }),
          ' (CC BY 4.0), copied to the server so they show offline.' + (plus ? ' Compose Manager Plus shows the same picture.' : '')
        ]));
        if (draft.name) find(draft.name);
      }

      drawPanel();
      return field('Icon', [tabs, panel, swatches]);
    }

    /* ---- right: compose file, .env, service labels ---- */
    var right = U.el('div.sf-ed-col.sf-cm-files');
    var fileTabs = U.el('div.sf-tabs.sf-cm-filetabs', { role: 'tablist', 'aria-label': 'Stack files' });
    var pane = U.el('div.sf-cm-pane');

    function drawFileTabs() {
      U.clear(fileTabs);
      [['compose', composeName], ['env', envName], ['labels', 'Service labels']].forEach(function (pair) {
        fileTabs.appendChild(U.el('button.sf-tab' + (pair[0] === 'labels' ? '' : '.sf-mono'), {
          type: 'button', role: 'tab', 'aria-selected': String(tab === pair[0]),
          onClick: function () { tab = pair[0]; drawFileTabs(); drawPane(); }
        }, pair[1]));
      });
    }

    function drawPane() {
      U.clear(pane);
      if (refs.loading) { pane.appendChild(U.el('div.sf-ed-hint', { text: 'Reading the stack’s files…' })); return; }
      if (tab === 'compose') {
        var check = U.el('div.sf-cm-check', { 'aria-live': 'polite' });
        pane.appendChild(codeArea(draft.compose, composeName + ' file', function (v) { draft.compose = v; checkCompose(check); }));
        pane.appendChild(check);
        checkCompose(check, true);
      } else if (tab === 'env') {
        var info = U.el('div.sf-cm-check');
        pane.appendChild(codeArea(draft.env, envName + ' file', function (v) { draft.env = v; checkEnv(info); }));
        pane.appendChild(info);
        checkEnv(info);
      } else {
        drawLabels(pane);
      }
    }

    /* A text area with its line numbers beside it. */
    function codeArea(value, label, onInput) {
      var gutter = U.el('div.sf-cm-gutter', { 'aria-hidden': 'true' });
      var area = U.el('textarea.sf-cm-code', { spellcheck: 'false', wrap: 'off', 'aria-label': label, autocapitalize: 'off' });
      area.value = value;
      function number() {
        var n = area.value.split('\n').length, out = [];
        for (var i = 1; i <= n; i++) out.push(i);
        gutter.textContent = out.join('\n');
      }
      area.addEventListener('input', function () { number(); onInput(area.value); });
      area.addEventListener('scroll', function () { gutter.scrollTop = area.scrollTop; });
      number();
      return U.el('div.sf-cm-codebox', null, [gutter, area]);
    }

    var checkLater = U.debounce(function (node) { checkCompose(node, true); }, 300);
    function checkCompose(node, now) {
      if (!now) { checkLater(node); return; }
      var y = yaml();
      node.className = 'sf-cm-check';
      if (!y) { node.textContent = ''; return; }
      try {
        var doc = y.load(draft.compose) || {};
        var n = doc.services && typeof doc.services === 'object' ? Object.keys(doc.services).length : 0;
        node.textContent = n ? 'Checked: ' + U.plural(n, 'service') + ', no problems found' : 'No services yet';
        if (!n) node.className = 'sf-cm-check is-warn';
      } catch (e) {
        node.className = 'sf-cm-check is-bad';
        node.textContent = (e.mark ? 'Line ' + (e.mark.line + 1) + ': ' : '') + (e.reason || e.message);
      }
    }

    /* "7 variables, passed to webserver by env_file" */
    function checkEnv(node) {
      var n = draft.env.split('\n').filter(function (l) { return /^\s*(export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=/.test(l); }).length;
      var users = [];
      var doc = parsed();
      Object.keys((doc && doc.services) || {}).forEach(function (svc) {
        var f = doc.services[svc] && doc.services[svc].env_file;
        var list = [].concat(f || []).map(function (x) { return typeof x === 'string' ? x : (x && x.path) || ''; });
        if (list.some(function (p) { return /(^|\/)\.env$/.test(p); })) users.push(svc);
      });
      node.textContent = U.plural(n, 'variable') + (users.length ? ', passed to ' + users.join(', ') + ' by env_file' : '');
    }

    function parsed() {
      var y = yaml();
      if (!y) return null;
      try { return y.load(draft.compose) || null; } catch (e) { return null; }
    }

    /* Each service of the compose file: its icon, WebUI and shell. */
    function drawLabels(box) {
      var doc = parsed();
      if (!yaml()) { box.appendChild(U.el('div.sf-ed-hint', { text: 'Compose Manager’s page reads the services; it is not on this page.' })); return; }
      var services = doc && doc.services ? Object.keys(doc.services) : [];
      if (!services.length) { box.appendChild(U.el('div.sf-ed-hint', { text: 'The compose file has no services to label yet.' })); return; }
      var members = stack ? S().members(stack) : [];
      var table = U.el('table.sf-cm-labels', null, [
        U.el('thead', null, [U.el('tr', null, ['Service', 'Icon', 'WebUI', 'Shell'].map(function (h) { return U.el('th', { text: h }); }))])
      ]);
      var tbody = U.el('tbody');
      services.forEach(function (svc) {
        var values = draft.labels[svc] || (draft.labels[svc] = labelValues(svc, doc));
        var ct = members.filter(function (c) { return c.service === svc; })[0];
        var shell = U.el('select.sf-input.sf-cm-shell', {
          'aria-label': 'Shell for ' + svc,
          onChange: function (e) { values.shell = e.target.value; }
        }, SHELLS.concat(SHELLS.indexOf(values.shell) === -1 ? [values.shell] : []).map(function (sh) {
          return U.el('option', { value: sh, selected: sh === values.shell, text: sh || 'default' });
        }));
        tbody.appendChild(U.el('tr', { 'data-service': svc }, [
          U.el('td', null, [U.el('span.sf-cm-svc', null, [
            ct ? SF.render.containerTile(ct, 'sf-cm-svc-tile') : U.el('span.sf-cm-svc-tile.sf-tile-letter', { 'data-tint': 'slate', text: svc.charAt(0).toUpperCase() }),
            U.el('span.sf-mono', { text: svc })
          ])]),
          U.el('td', null, [U.el('input.sf-input.sf-mono', { type: 'text', value: values.icon, 'aria-label': 'Icon for ' + svc,
            onInput: function (e) { values.icon = e.target.value.trim(); } })]),
          U.el('td', null, [U.el('input.sf-input.sf-mono', { type: 'text', value: values.webui, 'aria-label': 'WebUI for ' + svc,
            onInput: function (e) { values.webui = e.target.value.trim(); } })]),
          U.el('td', null, [shell])
        ]));
      });
      table.appendChild(tbody);
      box.appendChild(U.el('div.sf-cm-labelwrap', null, [table]));
      box.appendChild(U.el('div.sf-ed-hint', { text: 'Shown on the Docker and Compose tabs and in each container’s menu, once the stack is brought up again.' }));
      if (opts.service) {
        var row = tbody.querySelector('[data-service="' + opts.service + '"] input');
        if (row) setTimeout(function () { row.focus(); }, 0);
        opts.service = null;
      }
    }

    /* As Compose Manager reads them: the override's label, else the
     * compose file's. */
    function labelValues(svc, doc) {
      var over = overrideDoc();
      var o = over && over.services && over.services[svc] && over.services[svc].labels;
      var m = doc.services[svc] && doc.services[svc].labels;
      function find(key) {
        var v = labelOf(o, key);
        return v !== undefined && v !== '' ? v : (labelOf(m, key) || '');
      }
      return { icon: find(LABEL.icon), webui: find(LABEL.webui), shell: find(LABEL.shell) };
    }

    function overrideDoc() {
      var y = yaml();
      if (!y || !draft.override.trim()) return null;
      try { return y.load(draft.override) || null; } catch (e) { return null; }
    }

    right.appendChild(fileTabs);
    right.appendChild(pane);

    /* ---- footer ---- */
    var error = U.el('div.sf-ed-error.sf-cm-save-error', { role: 'alert' });
    var saveBtn = U.el('button.sf-btn', { type: 'button', onClick: function () { submit(false); } }, creating ? 'Create' : 'Save');
    var upBtn = U.el('button.sf-btn.sf-btn-primary', { type: 'button', onClick: function () { submit(true); } }, creating ? 'Create and up' : 'Save and up');
    var footer = U.el('div.sf-dialog-foot.sf-cm-edfoot', null, [
      creating ? null : U.el('button.sf-btn.sf-btn-danger-outline', {
        type: 'button', onClick: function () { entry.close(); E.confirmDelete(stack); }
      }, 'Delete stack…'),
      creating ? null : U.el('button.sf-cm-more', {
        type: 'button', onClick: function () { entry.close(); moreInComposeManager(stack); }
      }, 'More in Compose Manager: git, extra files, profiles, credentials'),
      U.el('span.sf-foot-spacer'),
      error,
      U.el('button.sf-btn', { type: 'button', onClick: function () { entry.close(); } }, 'Cancel'),
      saveBtn,
      upBtn
    ]);

    var body = U.el('div.sf-dialog-body.sf-ed-body', null, [
      preview,
      U.el('div.sf-ed-cols.sf-cm-cols', null, [left, right])
    ]);

    drawPreview();
    drawFileTabs();
    refs.loading = !creating;
    drawPane();

    entry = SF.dialog.open({
      title: creating ? 'New stack' : 'Edit stack',
      lead: U.el('span.sf-sch-ftile', { 'data-color': draft.color, 'aria-hidden': 'true' }, [iconNode()]),
      body: body, footer: footer, width: 'var(--sf-cm-editor-max, 1000px)'
    });

    /* ---- reading the files ---- */
    if (!creating) {
      Promise.all([
        exec({ action: 'getYml', script: q(stack.key) }).then(json),
        exec({ action: 'getEnv', script: q(stack.key) }).then(json).catch(function () { return null; }),
        exec({ action: 'getOverride', script: q(stack.key) }).then(json).catch(function () { return null; }),
        plus ? exec({ action: 'getStackSettings', script: stack.key }).then(json) : Promise.resolve(null)
      ]).then(function (r) {
        draft.compose = loaded.compose = (r[0] && r[0].content) || '';
        draft.env = loaded.env = (r[1] && r[1].content) || '';
        draft.override = (r[2] && r[2].content) || '';
        if (r[0] && r[0].fileName) composeName = baseName(r[0].fileName);
        if (r[1] && r[1].fileName) envName = baseName(r[1].fileName);
        settings = r[3];
        if (settings && !draft.webui) { draft.webui = loaded.webui = settings.webuiUrl || ''; webInput.value = draft.webui; }
        var doc = parsed();
        Object.keys((doc && doc.services) || {}).forEach(function (svc) { draft.labels[svc] = labelValues(svc, doc); });
        loaded.labels = JSON.stringify(draft.labels);
        refs.loading = false;
        drawFileTabs();
        drawPane();
      }).catch(function (err) {
        refs.loading = false;
        U.clear(pane).appendChild(U.el('div.sf-ed-error', { text: 'Could not read the stack’s files: ' + err.message }));
        saveBtn.disabled = upBtn.disabled = true;
      });
    }

    /* ---- saving ---- */
    function submit(andUp) {
      error.textContent = '';
      var name = draft.name.trim().replace(/\s+/g, ' ');
      if (!name) { nameError.textContent = 'Give the stack a name'; nameInput.focus(); return; }
      /* By folder: the list is redrawn every few seconds, with new objects. */
      if (S().state.stacks.some(function (s) { return (!stack || s.key !== stack.key) && s.name.toLowerCase() === name.toLowerCase(); })) {
        nameError.textContent = 'Another stack already has that name'; nameInput.focus(); return;
      }
      /* The original runs a stack under its name: renamed while its
       * containers exist, they would carry on under the old one. */
      if (stack && !plus && name !== stack.name && S().members(stack).length
          && projectOriginal(name) !== projectOriginal(stack.name)) {
        nameError.textContent = 'Take the stack down before renaming it: Compose Manager runs it under its name.';
        nameInput.focus();
        return;
      }
      var labelsChanged = JSON.stringify(draft.labels) !== loaded.labels;
      var override = null;
      if (labelsChanged) {
        try { override = buildOverride(); } catch (e) { error.textContent = e.message; tab = 'labels'; drawFileTabs(); drawPane(); return; }
      }

      saveBtn.disabled = upBtn.disabled = true;
      upBtn.textContent = 'Saving…';
      var key = stack ? stack.key : null;

      var chain = creating ? create(name) : Promise.resolve(key);
      chain.then(function (k) {
        key = k;
        var steps = [];
        if (!creating && name !== stack.name) steps.push(function () { return exec({ action: 'changeName', script: q(key), newName: q(name) }).then(json); });
        if (draft.description !== (stack ? stack.description : '')) {
          var desc = plus ? draft.description : draft.description.replace(/\n/g, '<br>');
          steps.push(function () { return exec({ action: 'changeDesc', script: q(key), newDesc: q(desc) }).then(json); });
        }
        if (draft.compose !== loaded.compose) steps.push(function () { return saveFile('saveYml', key, draft.compose); });
        if (draft.env !== loaded.env) steps.push(function () { return saveFile('saveEnv', key, draft.env); });
        if (override !== null) steps.push(function () { return saveFile('saveOverride', key, override); });
        if (plus && (draft.webui !== loaded.webui || webIconChanged())) steps.push(function () { return savePlusSettings(key); });
        /* Plus's own picture is not kept here: left as it is, it stays Plus's. */
        steps.push(function () {
          return SF.api.stackLook(key, { color: draft.color, icon: draft.icon.type === 'url' ? null : draft.icon, webui: plus ? '' : draft.webui });
        });
        return steps.reduce(function (p, step) { return p.then(step); }, Promise.resolve());
      }).then(function () {
        entry.close();
        SF.jobs.toast('Stack “' + name + '” ' + (creating ? 'created' : 'saved'));
        return C.refresh();
      }).then(function () {
        if (!andUp) return;
        var now = S().stack(key);
        if (now) A().run(now, 'up');
      }).catch(function (err) {
        saveBtn.disabled = upBtn.disabled = false;
        upBtn.textContent = creating ? 'Create and up' : 'Save and up';
        error.textContent = err.message || 'Could not save';
        if (creating && key) { creating = false; stack = { key: key, name: name, description: '' }; }
      });
    }

    function webIconChanged() {
      return draft.icon.type === 'web' && draft.icon.url && (!stack || draft.icon.url !== stack.iconUrl);
    }

    /* Compose Manager answers a save with "<path> saved", or JSON when it
     * refuses. */
    function saveFile(action, key, text) {
      var params = { action: action, script: q(key), scriptContents: text };
      if (plus && action === 'saveOverride') params.managed = 1;
      return exec(params).then(function (raw) {
        if (/saved\s*$/.test(String(raw).trim())) return;
        json(raw);
        if (!raw) throw new Error('Compose Manager did not save ' + action.replace('save', '').toLowerCase());
      });
    }

    /* Plus removes whatever setStackSettings is not sent, so everything it
     * read is sent back with the WebUI and the icon changed. */
    function savePlusSettings(key) {
      var read = settings ? Promise.resolve(settings) : exec({ action: 'getStackSettings', script: key }).then(json);
      return read.then(function (s) {
        s = s || {};
        return exec({
          action: 'setStackSettings', script: key,
          iconUrl: webIconChanged() ? draft.icon.url : (s.iconUrl || ''),
          webuiUrl: draft.webui,
          defaultProfile: s.defaultProfile || '',
          waitForHealthy: s.waitForHealthy ? 'true' : 'false',
          waitTimeout: s.waitTimeout === undefined || s.waitTimeout === null ? '' : String(s.waitTimeout),
          buildOnUpdate: s.buildOnUpdate ? 'true' : 'false'
        }).then(json);
      });
    }

    /* A new stack: Compose Manager makes its folder; its files follow. */
    function create(name) {
      var before = S().state.stacks.map(function (s) { return s.key; });
      var params = plus ? { action: 'addStack', stackName: name, stackDesc: draft.description }
                        : { action: 'addStack', stackName: q(name) };
      return exec(params).then(json).then(function (res) {
        if (plus && res && res.project) return res.project;
        return C.refresh().then(function () {
          var added = S().state.stacks.filter(function (s) { return before.indexOf(s.key) === -1; })[0];
          if (!added) throw new Error('Compose Manager did not create the stack');
          return added.key;
        });
      });
    }

    /* The labels, written the way Compose Manager writes them: every
     * service of the compose file has an entry with the managed label;
     * services no longer in it are dropped. A value cleared here is removed,
     * or set empty when the compose file itself sets it. */
    function buildOverride() {
      var y = yaml();
      if (!y) throw new Error('Compose Manager’s page is needed to write the labels');
      if (/!(override|reset|merge)\b/.test(draft.override)) {
        throw new Error('The override file uses !override, !reset or !merge; change its labels in Compose Manager.');
      }
      var main = parsed();
      if (!main || !main.services) throw new Error('Fix the compose file first: its services are needed for the labels');
      var over = overrideDoc() || {};
      if (!over.services || typeof over.services !== 'object') over.services = {};
      Object.keys(main.services).forEach(function (svc) {
        var entryDoc = over.services[svc] = over.services[svc] || {};
        var labels = entryDoc.labels;
        if (Array.isArray(labels)) {
          var asMap = {};
          labels.forEach(function (l) { var i = String(l).indexOf('='); if (i > 0) asMap[l.slice(0, i)] = l.slice(i + 1); });
          labels = asMap;
        }
        labels = entryDoc.labels = labels || {};
        labels[LABEL.managed] = 'composeman';
        var v = draft.labels[svc] || labelValues(svc, main);
        var mainLabels = main.services[svc] && main.services[svc].labels;
        ['icon', 'webui', 'shell'].forEach(function (k) {
          if (v[k]) labels[LABEL[k]] = v[k];
          else if (labelOf(mainLabels, LABEL[k])) labels[LABEL[k]] = '';
          else delete labels[LABEL[k]];
        });
      });
      Object.keys(over.services).forEach(function (svc) { if (!(svc in main.services)) delete over.services[svc]; });
      return y.dump(over, { forceQuotes: true });
    }

    return entry;
  };

  /* A label from a compose labels: block, a map or a list of k=v. */
  function labelOf(labels, key) {
    if (!labels) return undefined;
    if (Array.isArray(labels)) {
      for (var i = 0; i < labels.length; i++) {
        var s = String(labels[i]);
        if (s.indexOf(key + '=') === 0) return s.slice(key.length + 1);
      }
      return undefined;
    }
    return labels[key] === undefined || labels[key] === null ? undefined : String(labels[key]);
  }

  function baseName(path) { return String(path).split('/').pop() || path; }
  function firstLine(text) { return String(text || '').split('\n')[0]; }
  function projectOriginal(name) { return String(name).replace(/[. -]/g, '_').toLowerCase(); }

  /* Where Compose Manager will put a new stack: Plus by its project-name
   * rule, the original by its own. Shown before it exists, so roughly. */
  function folderFor(name, plus) {
    if (plus) {
      var p = name.toLowerCase().trim().replace(/[^a-z0-9_-]/g, '_').replace(/_+/g, '_').replace(/-+/g, '-').replace(/^[_-]+|[_-]+$/g, '');
      return p || 'compose';
    }
    return name.replace(/["'&()]/g, '').trim().replace(/\s+/g, '_');
  }

  /* Git sources, extra compose files, profiles and credentials: Compose
   * Manager's own editor. Plus's opens over the page; the original's is a
   * pane in its own section, so its list comes back (Classic view). */
  function moreInComposeManager(stack) {
    if (S().plus()) {
      if (typeof root.openEditorModalByProject === 'function') { root.openEditorModalByProject(stack.key, stack.name, 'settings'); return; }
    } else if (typeof root.editStack === 'function') {
      S().setClassic(true);
      var id = stack.key.replace(/\./g, '-').replace(/\s/g, '');
      setTimeout(function () { root.editStack('name' + id); }, 0);
      return;
    }
    SF.jobs.toast('Compose Manager’s editor is not on this page', 'error');
  }

  /* ---------------------------------------------------------------------
   * Delete stack
   * ------------------------------------------------------------------- */
  E.confirmDelete = function (stack) {
    var members = S().members(stack);
    var running = members.filter(function (ct) { return ct.state !== 'stopped'; }).length;
    var down = members.length > 0;

    var files = U.el('div.sf-cm-files-list', null, (stack.files || []).map(function (f) {
      return U.el('span.sf-mono', { text: f });
    }).concat([
      U.el('span', { text: 'Its name, description, icon and schedule' }),
      U.el('small.sf-mono', { text: stack.where })
    ]));

    var body = U.el('div.sf-dialog-body', null, [
      U.el('p.sf-dialog-text', { text: stack.indirect
        ? 'Its folder is deleted from the flash drive. Its compose files at ' + stack.indirect + ' stay.'
        : 'Its files are deleted from the flash drive:' }),
      files
    ]);

    var confirmBtn;
    function choice(value, title, text) {
      var input = U.el('input', {
        type: 'radio', name: 'sf-cm-del', checked: down === value,
        onChange: function () { down = value; paint(); }
      });
      return U.el('label.sf-cm-opt', { 'data-value': String(value) }, [
        input,
        U.el('span.sf-cm-opt-text', null, [U.el('b', { text: title }), U.el('span', { text: text })])
      ]);
    }
    var opts = null;
    if (members.length) {
      body.appendChild(U.el('p.sf-dialog-text', {
        text: 'Its ' + U.plural(members.length, 'container') + (running ? (running === members.length ? ' are running' : ', ' + running + ' running') : ' are stopped') + '. What should happen to them?'
      }));
      opts = U.el('div.sf-cm-opts', { role: 'radiogroup', 'aria-label': 'Its containers' }, [
        choice(true, 'Take the stack down first', 'Stops and removes its ' + U.plural(members.length, 'container') + '. Named volumes and folders on the array are kept.'),
        choice(false, 'Leave them running', 'They keep running and move to “Outside Compose Manager”, where they can be started and stopped but not brought up again.')
      ]);
      body.appendChild(opts);
    }

    function paint() {
      if (opts) Array.prototype.forEach.call(opts.children, function (l) { l.classList.toggle('is-on', l.dataset.value === String(down)); });
      confirmBtn.textContent = down ? 'Take down and delete' : 'Delete stack';
    }

    var entry;
    confirmBtn = U.el('button.sf-btn.sf-btn-danger', {
      type: 'button',
      onClick: function () {
        entry.close();
        var first = down ? A().run(stack, 'down') : Promise.resolve(true);
        first.then(function (ok) {
          if (!ok) { SF.jobs.toast('“' + stack.name + '” was not deleted: taking it down failed', 'error'); return; }
          return A().exec({ action: 'deleteStack', stackName: A().q(stack.key) }).then(A().json).then(function (res) {
            return SF.api.forgetStack(stack.key).then(function () {
              SF.jobs.toast(res && res.result === 'warning' && res.message
                ? 'Stack “' + stack.name + '” deleted. Files remain at ' + res.message
                : 'Stack “' + stack.name + '” deleted');
              return C.refresh();
            });
          });
        }).catch(function (err) { SF.jobs.toast(err.message, 'error'); });
      }
    }, '');
    var footer = U.el('div.sf-dialog-foot', null, [
      U.el('span.sf-foot-spacer'),
      U.el('button.sf-btn', { type: 'button', 'data-autofocus': '', onClick: function () { entry.close(); } }, 'Cancel'),
      confirmBtn
    ]);
    paint();
    entry = SF.dialog.open({ title: 'Delete stack “' + stack.name + '”?', body: body, footer: footer, width: '560px' });
  };
})(window);
