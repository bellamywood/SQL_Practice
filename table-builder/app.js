/* Table Builder: design tables, add rows, see the diagram. Everything runs in this page (sql.js), nothing is stored. */
(function () {
  'use strict';
  var $ = function (i) { return document.getElementById(i); };
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  var KW = /\b(CREATE TABLE|PRIMARY KEY|FOREIGN KEY|REFERENCES|NOT NULL|INSERT INTO|VALUES|SELECT|FROM|WHERE|AND|OR|ORDER BY|GROUP BY|INNER JOIN|LEFT JOIN|ON|AS|DELETE|DROP TABLE|NULL|INTEGER|TEXT|REAL|DATE)\b/g;
  function hl(sql) {
    return sql.split(/('[^']*')/).map(function (p, i) {
      var e = esc(p);
      if (i % 2) return '<span class="str">' + e + '</span>';
      return e.replace(KW, '<span class="kw">$1</span>').replace(/\b(\d+(\.\d+)?)\b/g, '<span class="num">$1</span>');
    }).join('');
  }
  function qid(s) { return '"' + String(s).replace(/"/g, '""') + '"'; }
  function idq(n) { return /^[A-Za-z_][A-Za-z0-9_]*$/.test(n) ? n : qid(n); }
  function sqlLit(v) {
    if (v === null || v === undefined) return 'NULL';
    if (typeof v === 'number') return String(v);
    return "'" + String(v).replace(/'/g, "''") + "'";
  }
  function fmt(v) { return v === null || v === undefined ? null : (typeof v === 'number' && !Number.isInteger(v) ? String(Math.round(v * 100) / 100) : String(v)); }

  var TYPES = [['TEXT', 'Text'], ['INTEGER', 'Whole number'], ['REAL', 'Decimal number'], ['DATE', 'Date (YYYY-MM-DD)']];
  function kind(t) {
    t = (t || '').toUpperCase();
    if (/INT/.test(t)) return 'int';
    if (/REAL|FLOA|DOUB|DEC|NUM/.test(t)) return 'real';
    if (/DATE/.test(t)) return 'date';
    return 'text';
  }

  /* ---------- state ---------- */
  var SQL = null, db = null, dirty = false, pos = {}, colorOf = {}, nColor = 0, lastNew = {};
  var B = null;                    // builder state
  var R = { table: '', vals: {} }; // row entry state
  var pending = null;              // confirm bar action

  function newDb() { var d = new SQL.Database(); d.run('PRAGMA foreign_keys=ON;'); return d; }
  function colorFor(n) { if (!(n in colorOf)) colorOf[n] = nColor++ % 6; return 'c' + colorOf[n]; }

  function schema() {
    var r = db.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid");
    var names = r.length ? r[0].values.map(function (v) { return v[0]; }) : [];
    var S = names.map(function (n) {
      var info = db.exec('PRAGMA table_info(' + qid(n) + ')')[0].values;
      var fr = db.exec('PRAGMA foreign_key_list(' + qid(n) + ')');
      fr = fr.length ? fr[0].values : [];
      var cols = info.map(function (c) { return { name: c[1], type: c[2] || '', notnull: !!c[3], pk: c[5] > 0, fk: null }; });
      fr.forEach(function (f) { cols.forEach(function (c) { if (c.name === f[3]) c.fk = { table: f[2], col: f[4] }; }); });
      var cnt = db.exec('SELECT COUNT(*) FROM ' + qid(n))[0].values[0][0];
      return { name: n, cols: cols, count: cnt };
    });
    var by = {};
    S.forEach(function (t) { by[t.name] = t; });
    S.forEach(function (t) {
      t.cols.forEach(function (c) {
        if (c.fk && !c.fk.col && by[c.fk.table]) {
          var p = by[c.fk.table].cols.filter(function (x) { return x.pk; })[0];
          if (p) c.fk.col = p.name;
        }
      });
    });
    return S;
  }
  function byName(S) { var m = {}; S.forEach(function (t) { m[t.name] = t; }); return m; }

  /* ---------- errors in plain English ---------- */
  function friendly(m, q) {
    var x;
    if ((x = /UNIQUE constraint failed: (\S+)/.exec(m))) return 'That key value is already used in ' + x[1].split(',')[0] + '. A primary key must be different in every row.';
    if ((x = /NOT NULL constraint failed: (\S+)/.exec(m))) return x[1] + ' cannot be empty. Type a value for it.';
    if (/FOREIGN KEY constraint failed/.test(m)) {
      if (/^\s*(delete|drop)/i.test(q || '')) return 'Other rows still point at this one. Delete or drop the rows (or table) that link to it first.';
      return 'A linked value does not exist in the other table yet. Add that row to the other table first, then come back.';
    }
    if (/foreign key mismatch/.test(m)) return 'A foreign key must point at the primary key of the other table, with the same name as it has there. Check the "Links to" choice.';
    if ((x = /table (\S+) already exists/.exec(m))) return 'There is already a table called ' + x[1] + '. Pick another name, or drop the old one first.';
    if ((x = /no such table: (\S+)/.exec(m))) return 'There is no table called ' + x[1] + ' here. Check the spelling and that it has not been dropped.';
    if ((x = /no such column: (\S+)/.exec(m))) return 'There is no column called ' + x[1] + '. Check the spelling against the table headings in the diagram.';
    if ((x = /ambiguous column name: (\S+)/.exec(m))) return x[1] + ' is in more than one table. Say which one by writing table.column.';
    if (/incomplete input/.test(m)) return 'Your statement looks unfinished. Is a quote or bracket missing?';
    if ((x = /near "([^"]*)"/.exec(m))) return 'The database got stuck near "' + x[1] + '". Check commas, quotes, brackets, spelling and the order of the words.';
    if (/datatype mismatch/.test(m)) return 'A value does not fit its column type. Whole-number columns need digits only.';
    return m;
  }
  function runSql(q) {
    try {
      var res = db.exec(q);
      if (res.length) { var l = res[res.length - 1]; return { cols: l.columns, rows: l.values }; }
      return { cols: [], rows: [], none: true };
    } catch (e) { return { err: e.message }; }
  }
  function setMsg(el, cls, text) { el.className = 'msg' + (cls ? ' ' + cls : ''); el.textContent = text || ''; }

  /* ---------- confirm bar ---------- */
  function ask(text, yes, fn) {
    pending = fn;
    var a = $('ask');
    a.hidden = false;
    a.innerHTML = '<span>' + esc(text) + '</span> <button type="button" class="sm warnb" id="askyes">' + esc(yes) + '</button> <button type="button" class="sm" id="askno">Cancel</button>';
    $('askyes').addEventListener('click', function () { var f = pending; closeAsk(); if (f) f(); });
    $('askno').addEventListener('click', closeAsk);
    $('askno').focus();
  }
  function closeAsk() { pending = null; $('ask').hidden = true; $('ask').innerHTML = ''; }

  /* ---------- tabs ---------- */
  function showTab(name) {
    ['design', 'rows', 'sql'].forEach(function (n) {
      var on = n === name;
      $('tab-' + n).setAttribute('aria-selected', on ? 'true' : 'false');
      $('p-' + n).hidden = !on;
    });
  }

  /* ---------- builder ---------- */
  var RESERVED = /^(select|from|where|table|order|group|by|index|key|values|insert|delete|drop|create|update|set|and|or|not|null|primary|foreign|references|check|default|unique|join|on|as|in|is|like|limit|having|case|when|then|else|end|view|trigger|transaction|commit|rollback|constraint|column|alter|add|all|any|exists|into|inner|left|right|full|cross|natural|using|distinct|union|except|intersect|between|asc|desc)$/i;
  function idProblem(n, what) {
    if (!n) return 'Give ' + what + ' a name.';
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(n)) return 'The name "' + n + '" (' + what + ') can only use letters, numbers and underscores, must start with a letter, and cannot have spaces.';
    if (RESERVED.test(n) || /^sqlite_/i.test(n)) return '"' + n + '" is a word SQL already uses. Pick a different name for ' + what + '.';
    return null;
  }
  function freshB() { return { name: '', cols: [{ name: '', type: 'TEXT', pk: true, fk: '' }, { name: '', type: 'TEXT', pk: false, fk: '' }] }; }

  function fkOptions(S) {
    var o = [];
    S.forEach(function (t) {
      var pks = t.cols.filter(function (c) { return c.pk; });
      if (pks.length === 1) o.push({ v: t.name + '|' + pks[0].name, label: t.name + ' (' + pks[0].name + ')', type: pks[0].type });
    });
    return o;
  }
  function renderBuilder() {
    var S = schema(), opts = fkOptions(S), h = '';
    B.cols.forEach(function (c) { if (c.fk && !opts.some(function (o) { return o.v === c.fk; })) c.fk = ''; });
    $('bname').value = B.name;
    B.cols.forEach(function (c, i) {
      h += '<div class="bcol" data-i="' + i + '"><div class="bnum">Column ' + (i + 1) + '</div>' +
        '<label>Name<input class="cn" type="text" maxlength="40" autocomplete="off" spellcheck="false" value="' + esc(c.name) + '" placeholder="for example: BookID"></label>' +
        '<label>Type<select class="ct">' + TYPES.map(function (t) { return '<option value="' + t[0] + '"' + (c.type === t[0] ? ' selected' : '') + '>' + t[1] + '</option>'; }).join('') + '</select></label>' +
        '<label class="chk"><input class="cp" type="checkbox"' + (c.pk ? ' checked' : '') + '> Primary key</label>' +
        '<label>Links to (foreign key)<select class="cf"><option value="">Nothing</option>' + opts.map(function (o) { return '<option value="' + esc(o.v) + '"' + (c.fk === o.v ? ' selected' : '') + '>' + esc(o.label) + '</option>'; }).join('') + '</select></label>' +
        (B.cols.length > 1 ? '<button type="button" class="sm warnb cx" aria-label="Remove column ' + (i + 1) + '">Remove</button>' : '') + '</div>';
    });
    $('bcols').innerHTML = h;
    updatePreview();
  }
  function buildSql(S) {
    var problems = [], by = byName(S), n = B.name.trim(), tip = null;
    var p = idProblem(n, 'the table');
    if (p) problems.push(p); else if (S.some(function (t) { return t.name.toLowerCase() === n.toLowerCase(); })) problems.push('There is already a table called ' + n + '. Pick another name.');
    var seen = {}, pks = [], lines = [], cons = [], any = false;
    B.cols.forEach(function (c, i) {
      var nm = c.name.trim(), lab = 'Column ' + (i + 1);
      var q = idProblem(nm, lab.toLowerCase());
      if (q) problems.push(lab + ': ' + q); else if (seen[nm.toLowerCase()]) problems.push(lab + ': you already have a column called ' + nm + '.'); else seen[nm.toLowerCase()] = 1;
      if (c.pk) pks.push({ c: c, nm: nm || 'column_name' });
    });
    if (!pks.length) problems.push('Choose a primary key: tick Primary key on the column that is different in every row.');
    var single = pks.length === 1;
    B.cols.forEach(function (c) {
      var nm = c.name.trim() || 'column_name', s = nm + ' ' + c.type;
      if (c.pk && single) { s += ' PRIMARY KEY'; if (c.type !== 'INTEGER') s += ' NOT NULL'; }
      else if (c.pk) s += ' NOT NULL';
      lines.push(s);
      if (c.fk) {
        var f = c.fk.split('|');
        cons.push('FOREIGN KEY (' + nm + ') REFERENCES ' + f[0] + '(' + f[1] + ')');
        var par = by[f[0]];
        var pc = par && par.cols.filter(function (x) { return x.name === f[1]; })[0];
        if (pc && kind(pc.type) !== kind(c.type)) problems.push((c.name.trim() || 'A column') + ' links to ' + f[0] + '.' + f[1] + ' but the types are different. A foreign key should have the same type as the key it points at.');
      }
    });
    if (!single && pks.length > 1) cons.unshift('PRIMARY KEY (' + pks.map(function (x) { return x.nm; }).join(', ') + ')');
    if (n && !/^tbl/i.test(n) && !p) tip = 'Tip: exam boards often start table names with tbl, for example tblBook. It is not required.';
    var all = lines.concat(cons);
    var sql = 'CREATE TABLE ' + (n || 'table_name') + ' (\n  ' + all.join(',\n  ') + '\n);';
    return { sql: sql, problems: problems, tip: tip };
  }
  function updatePreview() {
    var r = buildSql(schema());
    $('bcode').innerHTML = hl(r.sql);
    var h = r.problems.map(function (p) { return '<li class="bad">' + esc(p) + '</li>'; }).join('');
    if (!r.problems.length) h = '<li class="good">This table is ready to create.</li>';
    if (r.tip) h += '<li class="tip">' + esc(r.tip) + '</li>';
    $('bprob').innerHTML = h;
    $('bcreate').disabled = r.problems.length > 0;
    B.sql = r.sql;
  }
  function builderEvents() {
    $('bname').addEventListener('input', function () { B.name = this.value; updatePreview(); });
    $('bcols').addEventListener('input', function (e) {
      var row = e.target.closest('.bcol'); if (!row) return;
      var i = +row.getAttribute('data-i');
      if (e.target.classList.contains('cn')) { B.cols[i].name = e.target.value; updatePreview(); }
    });
    $('bcols').addEventListener('change', function (e) {
      var row = e.target.closest('.bcol'); if (!row) return;
      var i = +row.getAttribute('data-i'), c = B.cols[i];
      if (e.target.classList.contains('ct')) c.type = e.target.value;
      if (e.target.classList.contains('cp')) c.pk = e.target.checked;
      if (e.target.classList.contains('cf')) {
        c.fk = e.target.value;
        if (c.fk) {
          var f = c.fk.split('|'), par = byName(schema())[f[0]], pc = par && par.cols.filter(function (x) { return x.name === f[1]; })[0];
          if (pc) {
            var k = kind(pc.type);
            c.type = k === 'int' ? 'INTEGER' : k === 'real' ? 'REAL' : k === 'date' ? 'DATE' : 'TEXT';
            if (!c.name.trim()) c.name = f[1];
          }
          renderBuilder();
          return;
        }
      }
      updatePreview();
    });
    $('bcols').addEventListener('click', function (e) {
      if (!e.target.classList.contains('cx')) return;
      var i = +e.target.closest('.bcol').getAttribute('data-i');
      B.cols.splice(i, 1);
      renderBuilder();
    });
    $('badd').addEventListener('click', function () {
      B.cols.push({ name: '', type: 'TEXT', pk: false, fk: '' });
      renderBuilder();
      var inp = $('bcols').querySelectorAll('.cn'); inp[inp.length - 1].focus();
    });
    $('bcreate').addEventListener('click', function () {
      var r = buildSql(schema());
      if (r.problems.length) { setMsg($('bmsg'), 'err', r.problems[0]); return; }
      var res = runSql(r.sql);
      if (res.err) { setMsg($('bmsg'), 'err', friendly(res.err, r.sql)); return; }
      var made = B.name.trim();
      dirty = true; B = freshB();
      R.table = made; R.vals = {};
      renderAll();
      setMsg($('bmsg'), 'ok', 'Created ' + made + '. It is in the diagram now. Next: add rows in tab 2, or build another table here.');
    });
    $('bedit').addEventListener('click', function () {
      $('sql').value = B.sql || '';
      showTab('sql'); $('sql').focus();
      setMsg($('smsg'), '', 'Edit the SQL if you like, then press Run.');
    });
  }

  /* ---------- row entry ---------- */
  function autoPk(t, c) { return c.pk && t.cols.filter(function (x) { return x.pk; }).length === 1 && /^INTEGER$/i.test(c.type); }
  function renderRowForm(S) {
    var sel = $('rtable'), by = byName(S);
    sel.innerHTML = S.length ? S.map(function (t) { return '<option value="' + esc(t.name) + '">' + esc(t.name) + '</option>'; }).join('') : '<option value="">(no tables yet)</option>';
    if (!by[R.table]) { R.table = S.length ? S[0].name : ''; R.vals = {}; }
    sel.value = R.table;
    var host = $('rform');
    if (!R.table) { host.innerHTML = '<p class="note">Create a table in tab 1 first, then come back to add rows.</p>'; $('rcode').innerHTML = ''; $('radd').disabled = true; return; }
    $('radd').disabled = false;
    var t = by[R.table], h = '';
    t.cols.forEach(function (c, i) {
      var badge = (c.pk ? '<span class="bd pkb">PK</span>' : '') + (c.fk ? '<span class="bd fkb">FK</span>' : '');
      var v = R.vals[c.name] === undefined ? '' : R.vals[c.name];
      h += '<div class="rcol"><label for="rv' + i + '">' + esc(c.name) + ' ' + badge + ' <span class="ty">' + esc(typeLabel(c.type)) + '</span></label>';
      if (c.fk && by[c.fk.table]) {
        var par = by[c.fk.table], label = par.cols.filter(function (x) { return !x.pk && kind(x.type) === 'text'; })[0];
        var q = 'SELECT ' + qid(c.fk.col) + (label ? ', ' + qid(label.name) : '') + ' FROM ' + qid(par.name) + ' ORDER BY 1';
        var rows = db.exec(q); rows = rows.length ? rows[0].values : [];
        h += '<select id="rv' + i + '" data-c="' + esc(c.name) + '"><option value="">(leave empty)</option>' + rows.map(function (r) {
          return '<option value="' + esc(r[0]) + '"' + (String(r[0]) === v ? ' selected' : '') + '>' + esc(r[0]) + (r.length > 1 && r[1] !== null ? ' (' + esc(r[1]) + ')' : '') + '</option>';
        }).join('') + '</select>';
        h += rows.length ? '<div class="hn">Pick a value that exists in ' + esc(par.name) + '.</div>' : '<div class="hn warnt">' + esc(par.name) + ' has no rows yet. Add a row there first.</div>';
      } else {
        var ph = autoPk(t, c) ? 'leave empty to number automatically' : ({ int: 'for example: 12', real: 'for example: 3.50', date: 'for example: 2026-10-07', text: '' })[kind(c.type)];
        h += '<input id="rv' + i + '" type="text" data-c="' + esc(c.name) + '" autocomplete="off" spellcheck="false" value="' + esc(v) + '" placeholder="' + esc(ph) + '">';
      }
      h += '</div>';
    });
    host.innerHTML = h;
    updateRowPreview(S);
  }
  function typeLabel(t) {
    var k = kind(t);
    return ({ int: 'whole number', real: 'decimal number', date: 'date', text: 'text' })[k];
  }
  function rowInsert(S) {
    var t = byName(S)[R.table], errs = [], vals = [], cols = [];
    if (!t) return null;
    t.cols.forEach(function (c) {
      var v = (R.vals[c.name] || '').trim(), k = kind(c.type), lit;
      cols.push(idq(c.name));
      if (v === '') {
        if (c.pk && !autoPk(t, c)) errs.push(c.name + ' is a primary key, so it needs a value.');
        else if (c.notnull && !autoPk(t, c)) errs.push(c.name + ' cannot be empty.');
        vals.push('NULL'); return;
      }
      if (k === 'int' && !/^-?\d+$/.test(v)) errs.push(c.name + ' is a whole number. Type digits only, like 12.');
      else if (k === 'real' && !/^-?\d+(\.\d+)?$/.test(v)) errs.push(c.name + ' is a decimal number, like 3.50.');
      else if (k === 'date') {
        var ok = /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;
        if (!ok) errs.push(c.name + ' is a date. Write it as year-month-day, like 2026-10-07.');
      }
      lit = (k === 'int' || k === 'real') ? v : "'" + v.replace(/'/g, "''") + "'";
      vals.push(lit);
    });
    var sql = 'INSERT INTO ' + idq(t.name) + ' (' + cols.join(', ') + ')\nVALUES (' + vals.join(', ') + ');';
    return { sql: sql, errs: errs };
  }
  function updateRowPreview(S) {
    var r = rowInsert(S || schema());
    $('rcode').innerHTML = r ? hl(r.sql) : '';
  }
  function rowEvents() {
    $('rtable').addEventListener('change', function () { R.table = this.value; R.vals = {}; setMsg($('rmsg'), '', ''); renderRowForm(schema()); });
    function grab(e) { var c = e.target.getAttribute && e.target.getAttribute('data-c'); if (c !== null && c !== undefined) { R.vals[c] = e.target.value; updateRowPreview(); } }
    $('rform').addEventListener('input', grab);
    $('rform').addEventListener('change', grab);
    $('rclear').addEventListener('click', function () { R.vals = {}; setMsg($('rmsg'), '', ''); renderRowForm(schema()); });
    $('radd').addEventListener('click', function () {
      var S = schema(), r = rowInsert(S);
      if (!r) return;
      if (r.errs.length) { setMsg($('rmsg'), 'err', r.errs[0]); return; }
      var res = runSql(r.sql);
      if (res.err) { setMsg($('rmsg'), 'err', friendly(res.err, r.sql)); return; }
      lastNew[R.table] = db.exec('SELECT last_insert_rowid()')[0].values[0][0];
      dirty = true; R.vals = {};
      renderAll();
      setMsg($('rmsg'), 'ok', 'Row added to ' + R.table + '. See it highlighted in the tables on the right. Add another, or press Clear boxes.');
    });
  }

  /* ---------- diagram ---------- */
  var W = 250, HH = 34, RH = 26, GAPX = 100, GAPY = 36, PAD = 24;
  function boxH(t) { return HH + t.cols.length * RH + 8; }
  function layout(S) {
    var by = byName(S), depth = {};
    Object.keys(pos).forEach(function (n) { if (!by[n]) delete pos[n]; });
    function d(t, seen) {
      if (t.name in depth) return depth[t.name];
      if (seen[t.name]) return 0;
      seen[t.name] = 1;
      var m = -1;
      t.cols.forEach(function (c) { if (c.fk && c.fk.table !== t.name && by[c.fk.table]) m = Math.max(m, d(by[c.fk.table], seen)); });
      delete seen[t.name];
      return (depth[t.name] = m + 1);
    }
    S.forEach(function (t) { d(t, {}); });
    S.forEach(function (t) {
      if (pos[t.name]) return;
      var x = PAD + depth[t.name] * (W + GAPX), y = PAD;
      S.forEach(function (o) { var p = pos[o.name]; if (p && Math.abs(p.x - x) < W / 2) y = Math.max(y, p.y + boxH(o) + GAPY); });
      pos[t.name] = { x: x, y: y };
    });
  }
  function trunc(s, n) { return s.length > n ? s.slice(0, n - 1) + '…' : s; }
  var curS = [];
  function renderDiagram(S) {
    curS = S;
    var wrap = $('dgwrap');
    if (!S.length) { wrap.innerHTML = '<p class="empty">No tables yet. Design your first table in tab 1, or choose an example at the top.</p>'; $('rels').innerHTML = '<li class="tip">No links yet.</li>'; return; }
    layout(S);
    var boxes = '';
    S.forEach(function (t) {
      var p = pos[t.name], H = boxH(t), cl = colorFor(t.name);
      boxes += '<g class="tbox ' + cl + '" data-t="' + esc(t.name) + '" transform="translate(' + p.x + ',' + p.y + ')" tabindex="0" role="group" aria-label="' + esc(t.name) + ', ' + t.cols.length + ' columns, ' + t.count + ' rows. Arrow keys move it.">' +
        '<rect class="bg" width="' + W + '" height="' + H + '" rx="9"/>' +
        '<rect class="hd" width="' + W + '" height="' + HH + '" rx="9"/><rect class="hd" y="' + (HH - 9) + '" width="' + W + '" height="9"/>' +
        '<text class="tn" x="12" y="22">' + esc(trunc(t.name, 22)) + '</text>' +
        '<text class="tc" x="' + (W - 10) + '" y="22" text-anchor="end">' + t.count + ' row' + (t.count === 1 ? '' : 's') + '</text>';
      t.cols.forEach(function (c, i) {
        var y = HH + i * RH;
        boxes += '<rect class="rb' + (c.fk ? ' fkr' : '') + (c.pk ? ' pkr' : '') + '" x="1" y="' + y + '" width="' + (W - 2) + '" height="' + RH + '"/>';
        var nx = 42;
        if (c.pk) boxes += '<rect class="bpk" x="8" y="' + (y + 5) + '" width="26" height="16" rx="4"/><text class="bt" x="21" y="' + (y + 17) + '" text-anchor="middle">PK</text>';
        if (c.fk) { var bx = c.pk ? 38 : 8; boxes += '<rect class="bfk" x="' + bx + '" y="' + (y + 5) + '" width="26" height="16" rx="4"/><text class="bt" x="' + (bx + 13) + '" y="' + (y + 17) + '" text-anchor="middle">FK</text>'; }
        if (c.pk && c.fk) nx = 72;
        boxes += '<text class="cn' + (c.pk ? ' u' : '') + '" x="' + nx + '" y="' + (y + 18) + '">' + esc(trunc(c.name, nx > 60 ? 13 : 17)) + '</text>' +
          '<text class="ct" x="' + (W - 10) + '" y="' + (y + 18) + '" text-anchor="end">' + esc(trunc((c.type || '').toUpperCase() || 'ANY', 8)) + '</text>';
      });
      boxes += '</g>';
    });
    wrap.innerHTML = '<svg id="dg" role="img" aria-label="Diagram of your tables" xmlns="http://www.w3.org/2000/svg"><g id="links"></g><g id="boxes">' + boxes + '</g></svg>';
    sizeSvg(); drawLinks();
    Array.prototype.forEach.call(wrap.querySelectorAll('.tbox'), wireBox);
    var rl = '';
    S.forEach(function (t) {
      t.cols.forEach(function (c) {
        if (!c.fk) return;
        var ok = byName(S)[c.fk.table];
        rl += ok ? '<li><b>' + esc(t.name) + '.' + esc(c.name) + '</b> links to <b>' + esc(c.fk.table) + '.' + esc(c.fk.col || '') + '</b>: each row in ' + esc(c.fk.table) + ' can appear many times in ' + esc(t.name) + '. <button type="button" class="sm jn" data-c="' + esc(t.name) + '|' + esc(c.name) + '">Write a JOIN</button></li>'
          : '<li class="bad"><b>' + esc(t.name) + '.' + esc(c.name) + '</b> points at ' + esc(c.fk.table) + ', which does not exist (dropped?).</li>';
      });
    });
    $('rels').innerHTML = rl || '<li class="tip">No links yet. To link two tables, make a column in one of them a foreign key (choose "Links to" in tab 1).</li>';
  }
  function sizeSvg() {
    var svg = $('dg'); if (!svg) return;
    var mx = 0, my = 0;
    curS.forEach(function (t) { var p = pos[t.name]; mx = Math.max(mx, p.x + W); my = Math.max(my, p.y + boxH(t)); });
    var w = mx + PAD + 40, h = my + PAD;
    svg.setAttribute('width', w); svg.setAttribute('height', h); svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
  }
  function drawLinks() {
    var g = $('links'); if (!g) return;
    var by = byName(curS), h = '';
    curS.forEach(function (t) {
      t.cols.forEach(function (c, ci) {
        if (!c.fk || !by[c.fk.table]) return;
        var P = by[c.fk.table], pi = 0;
        P.cols.forEach(function (x, i) { if (x.name === c.fk.col) pi = i; });
        var cp = pos[t.name], pp = pos[P.name];
        var yC = cp.y + HH + ci * RH + RH / 2, yP = pp.y + HH + pi * RH + RH / 2, sx, ex, d1, d2;
        if (cp.x >= pp.x + W + 30) { sx = cp.x; ex = pp.x + W; d1 = -1; d2 = 1; }
        else if (cp.x + W + 30 <= pp.x) { sx = cp.x + W; ex = pp.x; d1 = 1; d2 = -1; }
        else { sx = cp.x; ex = pp.x; d1 = -1; d2 = -1; }
        var off = (d1 === d2) ? 60 : Math.max(40, Math.abs(sx - ex) / 2);
        var d = 'M' + sx + ' ' + yC + ' C' + (sx + d1 * off) + ' ' + yC + ',' + (ex + d2 * off) + ' ' + yP + ',' + ex + ' ' + yP;
        h += '<g class="lk ' + colorFor(P.name) + '"><path class="line" d="' + d + '"/>' +
          '<text class="mk" x="' + (sx + d1 * 14) + '" y="' + (yC - 5) + '" text-anchor="middle">∞</text>' +
          '<text class="mk" x="' + (ex + d2 * 12) + '" y="' + (yP - 5) + '" text-anchor="middle">1</text>' +
          '<path class="hit" d="' + d + '" data-c="' + esc(t.name) + '|' + esc(c.name) + '" tabindex="0" role="button" aria-label="Write a join between ' + esc(t.name) + ' and ' + esc(P.name) + '"><title>Click to write a JOIN for ' + esc(t.name) + ' and ' + esc(P.name) + '</title></path></g>';
      });
    });
    g.innerHTML = h;
  }
  function wireBox(g) {
    var name = g.getAttribute('data-t'), sx, sy, ox, oy, drag = false;
    function move(x, y) {
      pos[name] = { x: Math.max(4, Math.round(x)), y: Math.max(4, Math.round(y)) };
      g.setAttribute('transform', 'translate(' + pos[name].x + ',' + pos[name].y + ')');
      drawLinks();
    }
    g.addEventListener('pointerdown', function (e) {
      drag = true; sx = e.clientX; sy = e.clientY; ox = pos[name].x; oy = pos[name].y;
      g.setPointerCapture(e.pointerId); g.classList.add('dragging');
    });
    g.addEventListener('pointermove', function (e) { if (drag) move(ox + e.clientX - sx, oy + e.clientY - sy); });
    function end() { if (drag) { drag = false; g.classList.remove('dragging'); sizeSvg(); } }
    g.addEventListener('pointerup', end); g.addEventListener('pointercancel', end);
    g.addEventListener('keydown', function (e) {
      var s = e.shiftKey ? 40 : 12, p = pos[name], k = e.key;
      if (k === 'ArrowLeft') move(p.x - s, p.y);
      else if (k === 'ArrowRight') move(p.x + s, p.y);
      else if (k === 'ArrowUp') move(p.x, p.y - s);
      else if (k === 'ArrowDown') move(p.x, p.y + s);
      else return;
      e.preventDefault(); sizeSvg();
    });
  }
  function joinFor(key) {
    var f = key.split('|'), S = schema(), by = byName(S), t = by[f[0]];
    if (!t) return;
    var c = t.cols.filter(function (x) { return x.name === f[1]; })[0];
    if (!c || !c.fk) return;
    var sql = 'SELECT *\nFROM ' + idq(t.name) + '\nINNER JOIN ' + idq(c.fk.table) + ' ON ' + idq(t.name) + '.' + idq(c.name) + ' = ' + idq(c.fk.table) + '.' + idq(c.fk.col) + ';';
    $('sql').value = sql;
    showTab('sql');
    setMsg($('smsg'), 'ok', 'A JOIN is written for you. Press Run to see the two tables joined. Try changing * to just the columns you want.');
    $('sql').focus();
  }
  function linkEvents() {
    $('dgwrap').addEventListener('click', function (e) { var c = e.target.getAttribute && e.target.getAttribute('data-c'); if (c) joinFor(c); });
    $('dgwrap').addEventListener('keydown', function (e) { if ((e.key === 'Enter' || e.key === ' ') && e.target.getAttribute && e.target.getAttribute('data-c')) { e.preventDefault(); joinFor(e.target.getAttribute('data-c')); } });
    $('rels').addEventListener('click', function (e) { if (e.target.classList.contains('jn')) joinFor(e.target.getAttribute('data-c')); });
    $('relayout').addEventListener('click', function () { pos = {}; renderDiagram(schema()); });
  }

  /* ---------- tables with rows ---------- */
  function renderData(S) {
    var host = $('data'), h = '';
    if (!S.length) { host.innerHTML = '<p class="empty">Your tables will appear here, with every row.</p>'; return; }
    S.forEach(function (t) {
      var cl = colorFor(t.name), rows = db.exec('SELECT rowid, * FROM ' + qid(t.name) + ' LIMIT 100');
      rows = rows.length ? rows[0].values : [];
      h += '<div class="dcard ' + cl + '" data-t="' + esc(t.name) + '"><div class="dh"><h3>' + esc(t.name) + '</h3><span class="rc">' + t.count + ' row' + (t.count === 1 ? '' : 's') + '</span><button type="button" class="sm warnb drop" data-t="' + esc(t.name) + '">Drop table</button></div><div class="tw"><table class="data"><tr>' +
        t.cols.map(function (c) { return '<th' + (c.pk ? ' class="pk"' : '') + '>' + esc(c.name) + (c.pk ? ' <span class="bd pkb">PK</span>' : '') + (c.fk ? ' <span class="bd fkb">FK</span>' : '') + '</th>'; }).join('') + '<th><span class="vh">Delete</span></th></tr>';
      if (!rows.length) h += '<tr><td colspan="' + (t.cols.length + 1) + '" class="null">No rows yet. Add some in tab 2.</td></tr>';
      rows.forEach(function (r) {
        h += '<tr' + (lastNew[t.name] === r[0] ? ' class="new"' : '') + '>' + r.slice(1).map(function (v, i) {
          var s = fmt(v);
          return s === null ? '<td class="null">NULL</td>' : '<td' + (t.cols[i].fk ? ' class="fkv"' : '') + '>' + esc(s) + '</td>';
        }).join('') + '<td><button type="button" class="sm rdel" data-t="' + esc(t.name) + '" data-r="' + r[0] + '" aria-label="Delete this row from ' + esc(t.name) + '">Delete</button></td></tr>';
      });
      h += '</table></div>' + (t.count > 100 ? '<div class="rc">Showing the first 100 rows.</div>' : '') + '</div>';
    });
    host.innerHTML = h;
  }
  function dataEvents() {
    $('data').addEventListener('click', function (e) {
      var b = e.target;
      if (b.classList.contains('rdel')) {
        var q = 'DELETE FROM ' + qid(b.getAttribute('data-t')) + ' WHERE rowid = ' + (+b.getAttribute('data-r'));
        var res = runSql(q);
        if (res.err) { setMsg($('barmsg'), 'err', friendly(res.err, q)); return; }
        dirty = true; setMsg($('barmsg'), '', ''); renderAll();
      } else if (b.classList.contains('drop')) {
        var tn = b.getAttribute('data-t');
        ask('Drop the table ' + tn + ' and all its rows? This cannot be undone.', 'Yes, drop it', function () {
          var r2 = runSql('DROP TABLE ' + qid(tn));
          if (r2.err) { setMsg($('barmsg'), 'err', friendly(r2.err, 'drop')); return; }
          dirty = true; setMsg($('barmsg'), 'ok', 'Dropped ' + tn + '.'); renderAll();
        });
      }
    });
  }

  /* ---------- SQL tab ---------- */
  function resultHtml(r) {
    if (r.none) return '<div class="rc">That ran. Look at the tables on the right to see what changed.</div>';
    var h = '<div class="tw"><table class="data"><tr>' + r.cols.map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('') + '</tr>';
    r.rows.slice(0, 200).forEach(function (row) { h += '<tr>' + row.map(function (v) { var s = fmt(v); return s === null ? '<td class="null">NULL</td>' : '<td>' + esc(s) + '</td>'; }).join('') + '</tr>'; });
    h += '</table></div><div class="rc">' + r.rows.length + ' row' + (r.rows.length === 1 ? '' : 's') + ' x ' + r.cols.length + ' column' + (r.cols.length === 1 ? '' : 's') + (r.rows.length > 200 ? ' (showing 200)' : '') + '</div>';
    return h;
  }
  function runUserSql() {
    var q = $('sql').value.trim();
    if (!q) { setMsg($('smsg'), 'err', 'Type your SQL in the box first.'); return; }
    if (/\brecursive\b/i.test(q)) { setMsg($('smsg'), 'err', 'Recursive queries are switched off here because one that never stops would freeze the page.'); return; }
    var r = runSql(q);
    if (r.err) { setMsg($('smsg'), 'err', friendly(r.err, q)); $('sout').innerHTML = ''; return; }
    if (!/^\s*select\b[^;]*;?\s*$/i.test(q)) dirty = true;
    setMsg($('smsg'), '', '');
    $('sout').innerHTML = resultHtml(r);
    renderAll();
  }
  function sqlEvents() {
    $('run').addEventListener('click', runUserSql);
    $('sql').addEventListener('keydown', function (e) { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runUserSql(); } });
    $('sclear').addEventListener('click', function () { $('sql').value = ''; setMsg($('smsg'), '', ''); $('sout').innerHTML = ''; $('sql').focus(); });
  }

  /* ---------- save, load, examples, reset ---------- */
  function dump() {
    var out = ['-- Table Builder file. Open it again with "Load a saved file".', 'PRAGMA foreign_keys=OFF;'];
    var r = db.exec("SELECT sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid");
    (r.length ? r[0].values : []).forEach(function (v) { out.push(v[0] + ';'); });
    schema().forEach(function (t) {
      var cs = t.cols.map(function (c) { return idq(c.name); }).join(', ');
      var rs = db.exec('SELECT * FROM ' + qid(t.name));
      if (rs.length) rs[0].values.forEach(function (row) { out.push('INSERT INTO ' + idq(t.name) + ' (' + cs + ') VALUES (' + row.map(sqlLit).join(', ') + ');'); });
    });
    out.push('PRAGMA foreign_keys=ON;');
    return out.join('\n') + '\n';
  }
  function replaceWith(script, okMsg) {
    var old = db, nd = new SQL.Database();
    try { nd.exec(script); nd.run('PRAGMA foreign_keys=ON;'); }
    catch (e) { nd.close(); setMsg($('barmsg'), 'err', 'That did not work: ' + friendly(e.message, script)); return false; }
    db = nd; old.close();
    pos = {}; lastNew = {}; R = { table: '', vals: {} }; B = freshB(); dirty = false;
    renderAll(); setMsg($('barmsg'), 'ok', okMsg);
    return true;
  }
  var EXAMPLES = {
    library: "CREATE TABLE tblMember (MemberID INTEGER PRIMARY KEY, FirstName TEXT, YearGroup INTEGER);\n" +
      "CREATE TABLE tblBook (BookID INTEGER PRIMARY KEY, Title TEXT, Author TEXT);\n" +
      "CREATE TABLE tblLoan (LoanID INTEGER PRIMARY KEY, BookID INTEGER, MemberID INTEGER, DateOut DATE, FOREIGN KEY (BookID) REFERENCES tblBook(BookID), FOREIGN KEY (MemberID) REFERENCES tblMember(MemberID));\n" +
      "INSERT INTO tblMember VALUES (1,'Alex',7),(2,'Bea',8),(3,'Cal',7);\n" +
      "INSERT INTO tblBook VALUES (1,'The Hobbit','Tolkien'),(2,'Matilda','Dahl'),(3,'Holes','Sachar'),(4,'Coraline','Gaiman');\n" +
      "INSERT INTO tblLoan VALUES (1,1,1,'2026-10-05'),(2,2,1,'2026-10-06'),(3,3,2,'2026-10-07'),(4,1,3,'2026-10-08');",
    clubs: "CREATE TABLE tblClub (ClubID INTEGER PRIMARY KEY, ClubName TEXT, Day TEXT);\n" +
      "CREATE TABLE tblStudent (StudentID INTEGER PRIMARY KEY, FirstName TEXT, YearGroup INTEGER);\n" +
      "CREATE TABLE tblMembership (StudentID INTEGER NOT NULL, ClubID INTEGER NOT NULL, Joined DATE, PRIMARY KEY (StudentID, ClubID), FOREIGN KEY (StudentID) REFERENCES tblStudent(StudentID), FOREIGN KEY (ClubID) REFERENCES tblClub(ClubID));\n" +
      "INSERT INTO tblClub VALUES (1,'Coding','Monday'),(2,'Chess','Tuesday'),(3,'Football','Thursday');\n" +
      "INSERT INTO tblStudent VALUES (1,'Dev',9),(2,'Ella',10),(3,'Finn',9);\n" +
      "INSERT INTO tblMembership VALUES (1,1,'2026-09-14'),(1,2,'2026-09-15'),(2,1,'2026-09-14'),(3,3,'2026-09-16');"
  };
  function fileEvents() {
    $('save').addEventListener('click', function () {
      var blob = new Blob([dump()], { type: 'text/plain' }), a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'my_database.sql';
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
      dirty = false; setMsg($('barmsg'), 'ok', 'Saved my_database.sql to your downloads. Move it into your OneDrive folder.');
    });
    $('load').addEventListener('change', function () {
      var f = this.files[0], inp = this; if (!f) return;
      if (f.size > 500000) { setMsg($('barmsg'), 'err', 'That file is too big to be one of ours.'); inp.value = ''; return; }
      var rd = new FileReader();
      rd.onload = function () {
        var txt = String(rd.result);
        var go = function () { replaceWith(txt, 'Loaded ' + f.name + '.'); };
        if (schema().length) ask('Replace your current tables with ' + f.name + '?', 'Yes, replace', go); else go();
        inp.value = '';
      };
      rd.readAsText(f);
    });
    $('ex').addEventListener('change', function () {
      var k = this.value, sel = this; if (!k) return;
      var go = function () { replaceWith(EXAMPLES[k], 'Example loaded. Look at the diagram: the lines show which key points at which table. Try the JOIN buttons.'); };
      if (schema().length) ask('Replace your current tables with the example?', 'Yes, replace', go); else go();
      sel.value = '';
    });
    $('again').addEventListener('click', function () {
      ask('Delete all your tables and start again with an empty database?', 'Yes, start again', function () { replaceWith('', 'Empty database. Design a table in tab 1.'); });
    });
    window.addEventListener('beforeunload', function (e) { if (dirty && schema().length) { e.preventDefault(); e.returnValue = ''; } });
  }

  /* ---------- tie it together ---------- */
  function renderAll() {
    var S = schema();
    renderDiagram(S); renderData(S); renderBuilder(); renderRowForm(S);
  }
  function tabEvents() {
    ['design', 'rows', 'sql'].forEach(function (n) { $('tab-' + n).addEventListener('click', function () { showTab(n); }); });
  }
  if (typeof initSqlJs !== 'function') { $('top').insertAdjacentHTML('afterend', '<p class="box warn">The SQL engine did not load. Keep engine.js in the same folder as this page.</p>'); return; }
  initSqlJs().then(function (S) {
    SQL = S; db = newDb(); B = freshB();
    tabEvents(); builderEvents(); rowEvents(); linkEvents(); dataEvents(); sqlEvents(); fileEvents();
    renderAll();
    document.body.setAttribute('data-ready', '1');
  });
})();
