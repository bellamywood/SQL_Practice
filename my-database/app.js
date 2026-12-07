/* My Database: type SQL, see the tables and the diagram. Everything runs in this page (sql.js), nothing is stored. */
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
  var SQL = null, db = null, dirty = false, pos = {}, colorOf = {}, nColor = 0;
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
    if (!S.length) { wrap.innerHTML = '<p class="empty">No tables yet. Type a CREATE TABLE in the SQL box, or choose an example at the top.</p>'; $('rels').innerHTML = '<li class="tip">No links yet.</li>'; return; }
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
        rl += ok ? '<li><b>' + esc(t.name) + '.' + esc(c.name) + '</b> links to <b>' + esc(c.fk.table) + '.' + esc(c.fk.col || '') + '</b></li>'
          : '<li class="bad"><b>' + esc(t.name) + '.' + esc(c.name) + '</b> points at ' + esc(c.fk.table) + ', which does not exist (dropped?).</li>';
      });
    });
    $('rels').innerHTML = rl || '<li class="tip">No links yet. A line appears when one table has a FOREIGN KEY ... REFERENCES another table.</li>';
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
          '</g>';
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
  function linkEvents() {
    $('relayout').addEventListener('click', function () { pos = {}; renderDiagram(schema()); });
  }
  /* ---------- table list ---------- */
  function renderList(S) {
    var host = $('tlist');
    if (!S.length) { host.innerHTML = '<p class="empty">No tables yet.</p>'; return; }
    var h = '<div class="tw"><table class="data"><tr><th>Table</th><th>Rows</th><th>Columns</th></tr>';
    S.forEach(function (t) {
      h += '<tr><td><b class="tnm ' + colorFor(t.name) + '">' + esc(t.name) + '</b></td><td>' + t.count + '</td><td>' + t.cols.map(function (c) {
        return esc(c.name) + (c.pk ? ' <span class="bd pkb">PK</span>' : '') + (c.fk ? ' <span class="bd fkb">FK</span>' : '');
      }).join(', ') + '</td></tr>';
    });
    host.innerHTML = h + '</table></div>';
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
    var out = ['-- My Database file. Open it again with "Load a saved file".', 'PRAGMA foreign_keys=OFF;'];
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
    pos = {}; dirty = false;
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
      var go = function () { replaceWith(EXAMPLES[k], 'Example loaded. The lines in the diagram show which key points at which table.'); };
      if (schema().length) ask('Replace your current tables with the example?', 'Yes, replace', go); else go();
      sel.value = '';
    });
    $('again').addEventListener('click', function () {
      ask('Delete all your tables and start again with an empty database?', 'Yes, start again', function () { replaceWith('', 'Empty database. Type a CREATE TABLE in the SQL box.'); });
    });
    window.addEventListener('beforeunload', function (e) { if (dirty && schema().length) { e.preventDefault(); e.returnValue = ''; } });
  }

  /* ---------- tie it together ---------- */
  /* ---------- command reference ---------- */
  var COMMANDS = [
 [
  "Make and remove tables",
  [
   [
    "CREATE TABLE",
    "Make a new table. Give every column a type.",
    "CREATE TABLE tblPet (PetID INTEGER PRIMARY KEY, Name TEXT, Age INTEGER, OwnerID INTEGER);"
   ],
   [
    "PRIMARY KEY",
    "The column that is different in every row.",
    "PetID INTEGER PRIMARY KEY"
   ],
   [
    "FOREIGN KEY",
    "A column that points at another table's primary key.",
    "FOREIGN KEY (OwnerID) REFERENCES tblOwner(OwnerID)"
   ],
   [
    "Data types",
    "Text, whole numbers, decimals and dates.",
    "Name TEXT, Age INTEGER, Price REAL, Born DATE"
   ],
   [
    "DROP TABLE",
    "Delete a whole table and all its rows.",
    "DROP TABLE tblPet;"
   ]
  ]
 ],
 [
  "Add, change and remove rows",
  [
   [
    "INSERT INTO",
    "Add a row. Values go in column order.",
    "INSERT INTO tblPet VALUES (4, 'Rex', 2, 1);"
   ],
   [
    "INSERT (some columns)",
    "Add a row, naming the columns you fill.",
    "INSERT INTO tblPet (PetID, Name) VALUES (5, 'Mo');"
   ],
   [
    "UPDATE",
    "Change values. Always use WHERE.",
    "UPDATE tblPet SET Age = 4 WHERE PetID = 1;"
   ],
   [
    "DELETE FROM",
    "Remove rows. The table stays.",
    "DELETE FROM tblPet WHERE PetID = 1;"
   ]
  ]
 ],
 [
  "Look at data",
  [
   [
    "SELECT",
    "Show the columns you choose.",
    "SELECT Name, Age FROM tblPet;"
   ],
   [
    "SELECT *",
    "Show every column.",
    "SELECT * FROM tblPet;"
   ],
   [
    "WHERE",
    "Only the rows that pass a test.",
    "SELECT * FROM tblPet WHERE Age > 3;"
   ],
   [
    "AND / OR",
    "Combine tests. Use brackets when you use both.",
    "SELECT * FROM tblPet WHERE (Age > 3 OR OwnerID = 1) AND Name <> 'Rex';"
   ],
   [
    "LIKE",
    "% stands for any letters.",
    "SELECT * FROM tblPet WHERE Name LIKE 'R%';"
   ],
   [
    "ORDER BY",
    "Sort the rows. DESC puts the biggest first.",
    "SELECT * FROM tblPet ORDER BY Age DESC;"
   ],
   [
    "AS",
    "Give a heading a new name.",
    "SELECT Name AS PetName FROM tblPet;"
   ],
   [
    "COUNT, SUM, AVG, MIN, MAX",
    "One answer from many rows.",
    "SELECT COUNT(*) AS Total, AVG(Age) AS MeanAge FROM tblPet;"
   ],
   [
    "GROUP BY",
    "One answer for each group.",
    "SELECT OwnerID, COUNT(*) AS Pets FROM tblPet GROUP BY OwnerID;"
   ]
  ]
 ],
 [
  "Join tables",
  [
   [
    "INNER JOIN",
    "Match rows from two tables: FROM a INNER JOIN b ON a.c = b.c",
    "SELECT tblPet.Name, tblOwner.OwnerName FROM tblPet INNER JOIN tblOwner ON tblPet.OwnerID = tblOwner.OwnerID;"
   ],
   [
    "LEFT JOIN",
    "Keep every row from the left table, even with no match.",
    "SELECT tblOwner.OwnerName, tblPet.Name FROM tblOwner LEFT JOIN tblPet ON tblOwner.OwnerID = tblPet.OwnerID;"
   ],
   [
    "Short table names",
    "Give each table a short name to type less.",
    "SELECT p.Name, o.OwnerName FROM tblPet p INNER JOIN tblOwner o ON p.OwnerID = o.OwnerID;"
   ]
  ]
 ]
];
  function renderCommands() {
    var h = '', n = 0;
    COMMANDS.forEach(function (g) {
      h += '<h3>' + esc(g[0]) + '</h3><div class="cmds">';
      g[1].forEach(function (c) {
        n++;
        h += '<span class="cw"><button type="button" class="cmd" aria-describedby="tip' + n + '">' + esc(c[0]) + '</button>' +
          '<span class="tip" role="tooltip" id="tip' + n + '"><span class="tw1">' + esc(c[1]) + '</span><code>' + esc(c[2]) + '</code></span></span>';
      });
      h += '</div>';
    });
    $('cmdlist').innerHTML = h;
  }

  function renderAll() {
    var S = schema();
    renderDiagram(S); renderList(S);
  }
  if (typeof initSqlJs !== 'function') { $('top').insertAdjacentHTML('afterend', '<p class="box warn">The SQL engine did not load. Keep engine.js in the same folder as this page.</p>'); return; }
  initSqlJs().then(function (S) {
    SQL = S; db = newDb();
    linkEvents(); sqlEvents(); fileEvents(); renderCommands();
    renderAll();
    document.body.setAttribute('data-ready', '1');
  });
})();
