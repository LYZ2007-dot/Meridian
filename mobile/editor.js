// Task and shared-session editing for the phone. Drafts stay in the sheet until Save.
(() => {
  'use strict';
  const P = Planner;
  const marks = {unmarked:'未标记',done:'已完成',incomplete:'没完成'};
  const at = s => s.day ? P.columnPoint(s.day, 0) : s.start;
  const plus = (s, mins) => P.toPoint(s.slice(0, 10), P.minute(s.slice(11)) + mins);
  const nextDate = s => P.shift(s.slice(0, 10), 1) + s.slice(10);
  const tomorrow = r => r.day ? {day:nextDate(r.day)} : {start:nextDate(r.start), end:nextDate(r.end)};
  const dateText = d => d.slice(0, 10).replace(/-/g, '/');
  const when = s => s.day ? dateText(s.day) + ' · 当天清单' :
    dateText(s.start) + ' ' + s.start.slice(11) + '–' + (dateText(s.start) === dateText(s.end) ? '' :
      (P.daysBetween(s.start.slice(0,10), s.end.slice(0,10)) === 1 ? '次日 ' : dateText(s.end) + ' ')) + s.end.slice(11);
  const entry = (s,id) => s?.items.find(item => item.taskId === id);
  const dateInput = (key, label, value) => `<input id="${key}" aria-label="${label}" type="date" min="1900-01-01" max="2199-12-31" value="${value}">`;
  const timeInput = (key, label, value) => `<input id="${key}" aria-label="${label}" type="time" value="${value}">`;
  const groupOptions = (groups,id) => groups.map(g =>
    `<option value="${g.id}" ${g.id === id ? 'selected' : ''}>${Mobile.esc(g.name)}</option>`).join('');
  const durationText = mins => (mins >= 60 ? Math.floor(mins / 60) + ' 小时' : '') +
    (mins % 60 ? (mins >= 60 ? ' ' : '') + mins % 60 + ' 分钟' : '');

  function historyHTML(task, sessions, current) {
    if (!sessions.length || (!task.start && sessions.length === 1 && task.extendable === false)) return '';
    const {esc, icon} = Mobile;
    const slots = (task.start ? [task,...sessions] : sessions).slice().sort((a,b) => at(b).localeCompare(at(a)));
    return `<details class="te-block te-history">
      <summary>${icon('History',18)}历次安排<span>${slots.length} 次</span>${icon('ChevronDown',16)}</summary>
      ${slots.map(s => {
        const row = s.items ? entry(s,task.id) : null;
        const progress = row ? row.progress : task.progress;
        const mark = P.itemOutcome(task,row);
        const badge = mark === 'done' ? ' · 已完成' : mark === 'incomplete' ? ' · 没完成' : '';
        return `<button type="button" data-occurrence="${s.items ? s.id : ''}" ${s.id === current ? 'disabled' : ''}>
          <span>${when(s)}${badge}${progress ? '<small>' + esc(progress) + '</small>' : ''}</span>
          ${s.id === current ? '本次' : icon('ChevronRight',16)}</button>`;
      }).join('')}</details>`;
  }

  // Only a group sheet has no primary task. sessionId: null selects an ordinary
  // (fixed) slot even when an imported task also has a history of sessions.
  function editTask({id, sessionId, group, day=P.columnDate(), start, continueTask=false, following} = {}) {
    const M = window.Mobile;
    const {data:plan, icon, esc, tasks} = M;
    const groupOnly = !id && !!(sessionId || following);
    const t = id ? tasks.get(id) : {...P.blank(),color:group ?? plan.groups[0].id};
    if (!t) return M.toast('找不到这条事项');
    const sessions = M.history.get(t.id) || [];
    const slot = sessionId === undefined ? P.nextSlot(t,sessions)?.id : sessionId;
    const source = continueTask ? null : (plan.sessions || []).find(s => s.id === slot);
    if ((sessionId && !source && !continueTask) || (!groupOnly && source && !entry(source,t.id))) {
      return M.toast('找不到这次安排');
    }
    const base = following || source || (!continueTask && t.start && t);
    // A date-only record stores the planning date itself. A clock default of
    // 02:00 would be on the next calendar date, so keep this seed on its day.
    const from = start || base?.start || (base?.day ? base.day + 'T09:00' : M.defaultTime(day));
    const to = !start && base?.end || plus(from, base?.start ? P.duration(base.start,base.end) : t.duration);
    const sourceItem = !groupOnly && source ? entry(source,t.id) : null;
    const progress = continueTask ? '' : P.occurrenceProgress(t,source);
    const fixedExtension = groupOnly || continueTask;
    let mode = !start && base?.day ? 'day' : start || base || fixedExtension ? 'time' : 'none';
    let mark = continueTask ? 'unmarked' : P.itemOutcome(t,sourceItem), starred = !!t.starred, deadline = !!t.deadline;
    let extended = !!(fixedExtension || (source ? t.extendable !== false : t.extendable === true));
    let together = groupOnly, dirty = false, busy = false;
    const current = source?.id || (!continueTask && t.id);
    const dates = [['day','只定日期'],['time','指定时段']];
    if (!fixedExtension) dates.unshift(['none','待安排']);

    const canSwitch = !id && !groupOnly && !continueTask;
    const form = M.sheet({
      title: continueTask ? '继续安排' : groupOnly ? '编辑整组安排' : id ? '编辑事项' : '新建事项',
      onSubmit: () => save(false),
      onCancel: () => !busy && (!dirty || M.confirm('放弃这次修改？','尚未保存的内容会丢失。','放弃修改')),
      html: `<div class="task-editor">
        ${canSwitch ? `<div class="te-block te-kind"><div class="te-segment" role="group" aria-label="创建类型">
          <button type="button" data-entry-kind="task" aria-pressed="true">日程事项</button>
          <button type="button" data-entry-kind="marker" aria-pressed="false">时间点</button>
        </div></div>` : ''}
        ${groupOnly ? '' : `<div class="te-block">
          <div class="te-line te-title">
            <input id="titleField" aria-label="事项名称" placeholder="要做什么？" maxlength="300" enterkeyhint="done" value="${esc(t.title)}">
            <button type="button" id="highlight" aria-label="标为重点" aria-pressed="${starred}">
              <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="m12 2.6 3.1 6.1 6.8 1-5 4.8 1.2 6.8-6.1-3.2-6.1 3.2 1.2-6.8-5-4.8 6.8-1z"/></svg>重点
            </button>
          </div>
          <label class="te-line te-select"><span id="teGroupIcon"></span>分组
            <select id="color" aria-label="分组">${groupOptions(plan.groups,t.color)}</select>${icon('ChevronDown',16)}
          </label>
        </div>`}

        <div class="te-block te-scheduling">
          <div class="te-segment" role="group" aria-label="安排方式">
            ${dates.map(([key,label]) => `<button type="button" data-mode="${key}">${label}</button>`).join('')}
          </div>
          <div id="teRange">
            <div class="te-line te-dates"><span id="teBegin">开始</span>
              ${dateInput('startDate','开始日期',from.slice(0,10))}${timeInput('startTime','开始时间',from.slice(11))}
            </div>
            <div id="teEnd" class="te-line te-dates"><span>结束</span>
              ${dateInput('endDate','结束日期',to.slice(0,10))}${timeInput('endTime','结束时间',to.slice(11))}
            </div>
            <p class="te-hint" id="teLength" aria-live="polite"></p>
            <label id="teExtend" class="te-line">${icon('Clock3',18)}可延长<input type="checkbox" id="extendable" role="switch" ${extended ? 'checked' : ''}></label>
            ${groupOnly ? '' : `<div id="teProgress">
              <label class="te-line">${icon('NotebookPen',18)}<input id="taskProgress" aria-label="本次进度" maxlength="2000" placeholder="本次进度（可选）" value="${esc(progress || '')}"></label>
              <p id="tePrevious" class="te-hint"></p>
              <button type="button" class="te-link" id="newSession"></button>
              <p id="teShared" class="te-hint">更改时间只移动这一项，其他事项仍在原时段。</p>
            </div>`}
            <div id="teMembers">
              <div id="teRows"></div>
              <label class="te-line">${icon('Search',17)}<input id="sessionQuery" type="search" maxlength="300" placeholder="搜索待办，或输入新事项" aria-label="搜索或添加事项" enterkeyhint="done"></label>
              <div id="teCreate" class="te-line">
                <select id="sessionGroup" aria-label="新事项分组">${groupOptions(plan.groups,t.color)}</select>
                <button type="button" class="te-link" id="createMember">${icon('Plus',16)}新建并加入</button>
              </div>
              <div id="teChoices"></div>
            </div>
          </div>
        </div>

        ${groupOnly ? '' : `<div class="te-block">
          <button type="button" class="te-link" id="addDeadline">${icon('CalendarClock',18)}添加截止时间</button>
          <div id="teDeadline">
            <div class="te-line te-dates"><span>截止</span>
              ${dateInput('deadlineDate','截止日期',t.deadline?.slice(0,10) || '')}
              <div id="teOptional">${timeInput('deadlineTime','截止时间',t.deadline?.slice(11) || '')}<span aria-hidden="true">设时间</span></div>
            </div>
            <div class="te-line te-tools"><span id="teDueHint">未选时间时，当天结束时截止</span>
              <button type="button" id="dateOnly">只保留日期</button>
              <button type="button" id="removeDeadline">移除截止时间</button>
            </div>
            <p id="teLate" class="te-hint te-alert">安排的结束时间晚于截止时间</p>
          </div>
          <label class="te-line">${icon('MapPin',18)}<input id="location" aria-label="地点" placeholder="添加地点" maxlength="300" value="${esc(t.location)}"></label>
          <label class="te-line te-notes">${icon('AlignLeft',18)}<textarea id="notes" aria-label="备注" placeholder="添加备注" rows="2" maxlength="50000"></textarea></label>
        </div>
        <div class="te-block">
          <div id="teOutcomeHead" class="te-outcome-head" hidden>
            <span id="teOutcomeScope">本次安排状态</span>
            ${id && !continueTask && !t.done ? '<button type="button" id="completeWholeTask">整项已完成</button>' : ''}
          </div>
          <div class="te-segment" role="group" aria-label="完成情况">
            ${Object.entries(marks).map(([key,label]) => `<button type="button" data-outcome="${key}">${label}</button>`).join('')}
          </div>
        </div>
        ${historyHTML(t,sessions,current)}`}
        <button type="button" class="te-block te-action" id="saveAndContinue">${icon('CalendarPlus',18)}保存并续排</button>
        ${!continueTask && (source || t.start) ? `<button type="button" class="te-block te-action" id="cancelOccurrence">${icon('CalendarOff',18)}${groupOnly ? '取消整组的这次安排' : '只取消这次安排'}</button>` : ''}
        ${id && !continueTask ? `<button type="button" class="te-block te-action te-alert" id="delete">${icon('Trash2',18)}删除整个事项</button>` : ''}
      </div>`
    });
    const $ = key => form.querySelector('#' + key);
    const all = s => [...form.querySelectorAll(s)];
    const show = (key, visible) => { if ($(key)) $(key).hidden = !visible; };
    const on = (key, fn) => { if ($(key)) $(key).onclick = fn; };
    const fail = (field, message) => { $(field).focus(); M.toast(message); };
    const readTime = name => $(name+'Date').value + 'T' + $(name+'Time').value;
    const due = () => deadline && $('deadlineDate').value ? $('deadlineDate').value +
      ($('deadlineTime').value ? 'T' + $('deadlineTime').value : '') : null;
    const range = () => mode === 'none' ? null : mode === 'day'
      ? {day:$('startDate').value} : {start:readTime('start'),end:readTime('end')};
    const flexible = () => mode !== 'none' && (extended || together);
    const validTime = s => s.length === 16 && P.validDate(s.slice(0,10));
    const error = r => !r ? '' : r.day !== undefined ? (P.validDate(r.day) ? '' : '请选择有效日期')
      : !validTime(r.start) || !validTime(r.end) ? '请填写开始和结束日期及时间'
      : r.end <= r.start ? '结束时间应晚于开始时间'
      : P.duration(r.start,r.end) > 365 * 1440 ? '一次安排请控制在 365 天内' : '';
    form.querySelector('.task-editor').oninput = () => {dirty = true;};

    // Participants other than the main task are staged separately so changing
    // time on one task never moves its neighbours without an explicit choice.
    const rows = (base?.items || []).filter(i => groupOnly || i.taskId !== t.id)
      .map(i => {
        const member = tasks.get(i.taskId);
        return {task:member,progress:i.progress || '',mark:P.itemOutcome(member,i)};
      });
    const staysClosed = (task,itemMark,origItem) =>
      !!task.done && (itemMark === 'done' || (itemMark === 'incomplete' && !!origItem?.incomplete));
    const carry = () => {
      const primaryOpen = !groupOnly && (flexible() ? !staysClosed(t,mark,sourceItem) : mark === 'unmarked');
      if (!together) return primaryOpen ? [t.id] : [];
      const rowOpen = r => !staysClosed(r.task,r.mark,source ? entry(source,r.task.id) : null);
      const unfinished = [
        ...(primaryOpen && mark !== 'done' ? [t.id] : []),
        ...rows.filter(r => r.mark !== 'done' && rowOpen(r)).map(r => r.task.id)
      ];
      if (unfinished.length) return unfinished;
      return [
        ...(primaryOpen ? [t.id] : []),
        ...rows.filter(rowOpen).map(r => r.task.id)
      ];
    };
    const prior = (history, id, before) => history.filter(s => s.id !== source?.id && at(s) < before && entry(s,id).progress)
      .sort((a,b) => at(b).localeCompare(at(a)))[0];
    function update() {
      const r = range(), timed = mode === 'time', issue = error(r);
      const shared = source?.items.length > 1;
      for (const b of all('[data-mode]')) {
        b.setAttribute('aria-pressed',b.dataset.mode === mode);
        b.hidden = b.dataset.mode === 'none' && together;
      }
      for (const b of all('[data-outcome]')) b.setAttribute('aria-pressed', b.dataset.outcome === mark);
      show('teRange', !!r);
      show('teEnd',timed);
      show('startTime',timed);
      show('teExtend',mode !== 'none' && !fixedExtension && !together);
      show('teProgress',flexible());
      show('teOutcomeHead',!groupOnly && flexible());
      if ($('teOutcomeScope')) $('teOutcomeScope').textContent = staysClosed(t,mark,sourceItem) ? '本次安排状态 · 整项已完成' : '本次安排状态';
      show('teMembers',together);
      show('teShared',shared && !together);
      show('saveAndContinue',flexible() && carry().length > 0);
      $('teBegin').textContent = timed ? '开始' : '日期';
      for (const input of all('.te-dates input')) input.disabled = !!input.closest('[hidden]');
      let length = issue;
      if (!issue && timed) {
        const separate = shared && !together && (!flexible() || r.start !== source.start || r.end !== source.end);
        const overlap = [...plan.tasks,...(plan.sessions || [])].filter(s =>
          (s.id !== current || separate) && s.start && s.start < r.end && s.end > r.start).length;
        length = '共 ' + durationText(P.duration(r.start,r.end)) +
          (overlap ? ' · 与 ' + overlap + ' 项重叠，仍可保存' : '');
      } else if (!issue && r) length = '显示在当天清单，不占用时段';
      $('teLength').textContent = length;
      $('teLength').classList.toggle('te-alert',!!issue);
      if (together) for (const el of all('[data-previous]')) {
        const id = el.dataset.previous;
        const last = r && !issue && prior(M.history.get(id) || [],id,at(r));
        el.textContent = last ? '上次 · ' + entry(last,id).progress : '';
      }
      if (groupOnly) return;
      const last = r && !issue && prior(sessions,t.id,at(r));
      $('tePrevious').textContent = last ? '上次 · ' + entry(last,t.id).progress : '';
      $('newSession').innerHTML = icon(together ? 'Minus' : 'ListChecks',18) +
        (together ? '返回单项编辑' : shared ? '编辑整组安排' : '一起安排其他事项');
      show('addDeadline',!deadline);
      show('teDeadline',deadline);
      $('deadlineDate').disabled = $('deadlineTime').disabled = !deadline;
      $('teOptional').classList.toggle('empty',!$('deadlineTime').value);
      show('dateOnly',!!$('deadlineTime').value);
      show('teDueHint',!$('deadlineTime').value);
      show('teLate',timed && !issue && !!due() && r.end > P.deadlineAt(due()));
    }

    // Keep the duration while moving the start, including across midnight.
    let prevStart = from;
    function updateTime() {
      const start = readTime('start'), end = readTime('end');
      if (validTime(start) && start !== prevStart) {
        if (validTime(end) && end > prevStart) {
          const next = plus(start,P.duration(prevStart,end));
          $('endDate').value = next.slice(0,10);
          $('endTime').value = next.slice(11);
        }
        prevStart = start;
      }
      update();
    }
    for (const input of all('.te-dates input')) input.oninput = updateTime;
    for (const b of all('[data-entry-kind="marker"]')) b.onclick = () => {
      const s = readTime('start');
      editMarker({day, at: validTime(s) ? s : from, title: $('titleField')?.value || '', allowSwitch: true});
    };
    for (const b of all('[data-mode]')) b.onclick = () => {
      const next = b.dataset.mode;
      if (next === mode) return;
      const start = readTime('start');
      if (validTime(start) && P.minute(start.slice(11)) < P.START_MINUTE) {
        // The day-only shelf belongs to the planning day that begins at 06:00.
        if (mode === 'day') $('startDate').value = P.shift($('startDate').value,1);
        else if (next === 'day') $('startDate').value = P.columnDate(start);
      }
      dirty = true;
      mode = next;
      updateTime();
    };
    $('extendable').onchange = () => { extended = $('extendable').checked; update(); };
    if (!groupOnly) {
      // Parsing a textarea's HTML content discards the first newline.
      $('notes').value = t.notes;
      const paint = () => {
        const g = plan.groups.find(g => g.id === +$('color').value);
        $('teGroupIcon').innerHTML = icon(g.icon,18);
        $('teGroupIcon').style.color = 'var(--tone-' + g.tone + ')';
      };
      paint();
      $('color').onchange = paint;
      on('highlight', () => { dirty = true; $('highlight').setAttribute('aria-pressed',starred = !starred); });
      for (const b of all('[data-outcome]')) b.onclick = () => { dirty = true; mark = b.dataset.outcome; update(); };
      on('addDeadline', () => {
        if (!$('deadlineDate').value) $('deadlineDate').value = range()?.day || range()?.end?.slice(0,10) || day;
        deadline = dirty = true;
        update();
      });
      on('removeDeadline', () => { deadline = false; dirty = true; update(); });
      on('dateOnly', () => { $('deadlineTime').value = ''; dirty = true; update(); });
      for (const b of all('[data-occurrence]')) b.onclick = async () => {
        if (dirty && !await M.confirm('切换到另一次安排？','当前未保存的修改会丢失。','切换')) return;
        editTask({id,sessionId:b.dataset.occurrence || null});
      };
    }

    const query = $('sessionQuery');
    function available() {
      const chosen = new Set([t.id,...rows.map(r => r.task.id)]);
      const q = query.value.toLowerCase().trim();
      return plan.tasks.filter(item => !chosen.has(item.id) && P.outcome(item) === 'unmarked' &&
        (item.title+' '+M.groups.get(item.color).name).toLowerCase().includes(q));
    }
    function choices() {
      const list = available(), q = query.value.trim();
      show('teCreate',!!q && !list.some(x => x.title === q));
      $('teChoices').innerHTML = list.map(item =>
        `<button type="button" class="te-line" data-pick="${item.id}"><span>${esc(item.title)}</span>
          <small>${esc(M.groups.get(item.color).name)}</small>${icon('Plus',16)}</button>`).join('');
      for (const b of all('[data-pick]')) b.onclick = () => add(tasks.get(b.dataset.pick));
    }
    function add(task) {
      if (!task || rows.some(r => r.task.id === task.id) || task.id === t.id) return;
      const existing = entry(source,task.id);
      rows.push({task,progress:existing?.progress || '',mark:P.itemOutcome(task,existing)});
      dirty = true;
      query.value = '';
      drawRows();
    }
    function addTyped() {
      const title = query.value.trim();
      if (!title) return;
      if (rows.some(r => r.task.title === title) || $('titleField')?.value.trim() === title)
        return fail('sessionQuery','这件事已在本次安排中');
      add(available().find(item => item.title === title) || {...P.blank(),title,color:+$('sessionGroup').value});
    }
    function drawRows() {
      $('teRows').innerHTML = rows.map(({task,progress,mark:rowMark},i) =>
        `<div class="te-member">
          <div class="te-line">
            <label><input type="checkbox" data-mark="${i}" ${rowMark === 'done' ? 'checked' : ''}>
              <span>${esc(task.title)}${rowMark === 'incomplete' ? '（没完成）' : ''}</span></label>
            <button type="button" data-detach="${i}" aria-label="从本次安排移除 ${esc(task.title)}">${icon('Minus',18)}</button>
          </div>
          <input data-progress="${i}" aria-label="${esc(task.title)}本次进度" placeholder="本次进度（可选）" maxlength="2000" value="${esc(progress)}">
          <p class="te-hint" data-previous="${task.id}"></p>
        </div>`
      ).join('');
      for (const box of all('[data-mark]')) box.onchange = () => {
        const row = rows[+box.dataset.mark];
        row.mark = box.checked ? 'done' : 'unmarked';
        dirty = true;
        drawRows();
      };
      for (const input of all('[data-progress]')) input.oninput = () => {rows[+input.dataset.progress].progress = input.value;};
      for (const b of all('[data-detach]')) b.onclick = async () => {
        const i = +b.dataset.detach, row = rows[i];
        if ((row.progress || entry(source,row.task.id)?.progress) &&
            !await M.confirm('从本次安排移除？','将移除「'+row.task.title+'」的本次进度。其他安排会保留。','移除')) return;
        rows.splice(i,1);
        dirty = true;
        drawRows();
      };
      choices();
      update();
    }
    on('newSession', async () => {
      if (together && !await M.confirm('返回单项编辑？','其他事项在本页的修改将被放弃。','返回')) return;
      together = !together;
      if (together) {
        $('sessionGroup').value = $('color').value;
        drawRows();
      } else {
        rows.length = 0;
        for (const item of source?.items || []) if (item.taskId !== t.id) {
          const member = tasks.get(item.taskId);
          rows.push({task:member,progress:item.progress || '',mark:P.itemOutcome(member,item)});
        }
        query.value = '';
        update();
      }
    });
    query.oninput = choices;
    query.onkeydown = e => {
      if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {e.preventDefault(); addTyped();}
    };
    on('createMember', addTyped);

    function sharedPlan(task,r,note) {
      let basePlan = plan;
      const selected = new Map();
      const items = rows.map(row => {
        let member = row.task, rowMark = row.mark;
        const orig = tasks.get(member.id);
        const origItem = source ? entry(source,member.id) : null;
        if (orig?.done && rowMark !== 'done' && !(rowMark === 'incomplete' && origItem?.incomplete)) {
          basePlan = P.setOccurrenceOutcome(basePlan,source,member.id,rowMark);
          member = basePlan.tasks.find(x => x.id === member.id) || P.withOutcome(member,'unmarked');
        } else if (orig?.done) {
          member = P.withOutcome(member,'done');
        } else if (member.done || member.incomplete) {
          member = P.withOutcome(member,'unmarked');
        }
        if (member.extendable === false) {
          const {extendable,...rest} = member;
          member = rest;
        }
        selected.set(member.id,member);
        const itemMark = member.done ? (rowMark === 'incomplete' ? 'incomplete' : (origItem?.done || origItem?.incomplete) ? 'done' : 'unmarked') : rowMark;
        return {taskId:member.id,progress:row.progress.trim(),
          ...(itemMark === 'done' ? {done:true} : {}),
          ...(itemMark === 'incomplete' ? {incomplete:true} : {})};
      });
      if (!groupOnly) {
        const orig = tasks.get(task.id);
        const origItem = source ? entry(source,task.id) : null;
        let primary = task;
        if (orig?.done && mark !== 'done' && !(mark === 'incomplete' && origItem?.incomplete)) {
          basePlan = P.setOccurrenceOutcome(basePlan,source,task.id,mark);
          const refreshed = basePlan.tasks.find(x => x.id === task.id);
          primary = P.withOutcome({...primary,start:refreshed?.start ?? null,end:refreshed?.end ?? null},'unmarked');
        } else if (orig?.done && source && orig.extendable !== false) {
          primary = P.withOutcome(primary,'done');
        } else {
          primary = P.withOutcome(primary,'unmarked');
        }
        // Converting a fixed slot to a shared one replaces that slot. Appending
        // a continuation must leave any existing fixed slot and progress intact.
        if (!source && !continueTask) primary = P.unscheduled({...primary,progress:undefined,extendable:undefined});
        else if (primary.extendable === false) primary = {...primary,extendable:undefined,...(source && !primary.start ? {progress:undefined} : {})};
        if (r.start && !primary.start && (r.start !== source?.start || r.end !== source?.end))
          primary.duration = P.duration(r.start,r.end);
        selected.set(primary.id,primary);
        const index = source ? source.items.slice(0,source.items.findIndex(item => item.taskId === primary.id))
          .filter(item => selected.has(item.taskId)).length : 0;
        const primaryMark = primary.done ? (mark === 'incomplete' ? 'incomplete' : (origItem?.done || origItem?.incomplete) ? 'done' : 'unmarked') : mark;
        items.splice(index,0,{taskId:primary.id,progress:note,
          ...(primaryMark === 'done' ? {done:true} : {}),
          ...(primaryMark === 'incomplete' ? {incomplete:true} : {})});
      }
      const additions = [...selected.values()].filter(x => !basePlan.tasks.some(y => y.id === x.id));
      const updated = [...additions,...basePlan.tasks.map(x => selected.get(x.id) || x)];
      const slot = {id:source?.id || P.id(),title:source?.title || '',...r,items};
      const next = P.putSession({...basePlan,tasks:updated},slot);
      if (source) {
        const detached = new Set(source.items.map(i => i.taskId));
        for (const item of items) detached.delete(item.taskId);
        for (const other of next.sessions || []) for (const i of other.items) detached.delete(i.taskId);
        if (detached.size) next.tasks = next.tasks.map(x => detached.has(x.id) && !x.start ? {...x,extendable:true} : x);
      }
      return next;
    }
    async function commit(next,message,r,again=false) {
      if (busy) return;
      if (M.data !== plan) return M.toast('数据有变动，请重新打开事项');
      busy = true;
      try {
        if (!await M.change(next,message)) return;
        M.close();
        if (r) M.locate({...r,taskId:groupOnly ? rows[0]?.task.id : t.id});
        if (again) {
          const ids = carry().filter(cid => {
            const savedTask = M.tasks.get(cid);
            return savedTask && P.outcome(savedTask) === 'unmarked';
          });
          if (ids.length) {
            const following = {...tomorrow(r),items:ids.map(taskId => ({taskId}))};
            editTask({id:ids.length === 1 ? ids[0] : undefined,continueTask:true,following});
          }
        }
      } finally { busy = false; }
    }
    async function save(again) {
      if (busy) return;
      const r = range(), issue = error(r);
      const title = $('titleField')?.value.trim();
      if (!groupOnly && !title) return fail('titleField','请填写事项名称');
      if (issue) return fail(mode === 'day' ? 'startDate' : 'endTime',issue);
      if (deadline && !P.validDate($('deadlineDate').value)) return fail('deadlineDate','请选择截止日期');
      if (together && query.value.trim()) return fail('sessionQuery','请选择待办、新建并加入，或清空搜索');
      if (groupOnly && !rows.length) {
        if (source) return cancelOccurrence();
        return fail('sessionQuery','请先加入一件事项');
      }
      if (!r && source && (progress || $('taskProgress').value) &&
          !await M.confirm('取消这次安排？','这次记录的进度也会移除，其他安排和进度会保留。','取消这次')) return;
      if (source && !flexible() && r?.start && t.start === r.start && t.end === r.end) {
        return fail('startTime','此时段已有同一事项的普通安排。请改期，或保留可延长以免覆盖进度。');
      }
      if (r && (continueTask || together)) {
        const members = [...(groupOnly ? [] : [t]),...rows.map(row => row.task)];
        const same = s => r.day ? r.day === s.day : r.start === s.start && r.end === s.end;
        const duplicate = members.find(item => {
          if (source && same(source) && entry(source,item.id)) return false;
          const keepFixed = item !== t || source || continueTask;
          return (keepFixed && same(item)) || (M.history.get(item.id) || []).some(s => s !== source && same(s));
        });
        if (duplicate && !await M.confirm('已有相同安排','「'+duplicate.title+'」已经安排在这个时间。继续保存会增加一次相同的安排。','仍然保存')) return;
      }
      const notes = !groupOnly && $('notes').value;
      const task = !groupOnly && P.withOutcome({...t,title,color:+$('color').value,starred,
        deadline:due(),location:$('location').value.trim(),notes:notes === t.notes.replace(/\r\n?/g,'\n') ? t.notes : notes},mark);
      const note = $('taskProgress')?.value.trim() || '';
      const next = together || continueTask ? sharedPlan(task,r,note) :
        P.arrangeTask(plan,task,source,r,flexible(),!r && source ? '' : note,flexible()?mark:undefined);
      // Editing notes on a historical slot must not change the duration of
      // the next drop. Only an actual time edit updates this default.
      if (source && !groupOnly && !together && flexible() && r.start &&
          r.start === source.start && r.end === source.end && !t.start) {
        next.tasks = next.tasks.map(item => item.id === t.id ? {...item,duration:t.duration} : item);
      }
      return commit(next,continueTask ? '已续排' : r ? '已保存安排' : '已保存事项',r,again);
    }
    async function completeWhole() {
      if (busy) return;
      const r = range(), issue = error(r);
      const title = $('titleField')?.value.trim();
      if (!title) return fail('titleField','请填写事项名称');
      if (issue) return fail(mode === 'day' ? 'startDate' : 'endTime',issue);
      if (deadline && !P.validDate($('deadlineDate').value)) return fail('deadlineDate','请选择截止日期');
      const notes = $('notes').value;
      const task = P.withOutcome({...t,title,color:+$('color').value,starred,
        deadline:due(),location:$('location').value.trim(),notes:notes === t.notes.replace(/\r\n?/g,'\n') ? t.notes : notes},'unmarked');
      const note = $('taskProgress')?.value.trim() || '';
      const preserveMark = sourceItem?.incomplete && mark === 'incomplete' ? 'incomplete' : sourceItem?.done && mark === 'done' ? 'done' : undefined;
      const arranged = together ? sharedPlan(task,r,note) :
        P.arrangeTask(plan,task,source,r,flexible(),!r && source ? '' : note,preserveMark);
      const next = P.setTaskOutcome(arranged,t.id,'done');
      return commit(next,'整项已完成',r,false);
    }
    async function cancelOccurrence() {
      const label = groupOnly ? '取消整组的这次安排？' : '只取消这次安排？';
      const lost = source?.items.some(i => (groupOnly || i.taskId === t.id) && i.progress);
      const text = when(source || t) + '。' + (lost ? '本次进度也会移除。' : '') + '事项和其他安排会保留。';
      if (await M.confirm(label,text,'确认取消')) {
        return commit(P.cancelPlacement(plan,source,groupOnly ? undefined : t.id),'已取消本次安排');
      }
    }
    on('completeWholeTask', completeWhole);
    on('saveAndContinue', () => save(true));
    on('cancelOccurrence',cancelOccurrence);
    on('delete',async () => {
      const count = sessions.length + Number(!!t.start);
      const text = '将删除「' + t.title + '」' + (count ? '和全部 ' + count + ' 次安排及进度' : '') + '。其他事项会保留。';
      if (await M.confirm('删除整个事项？',text,'删除')) return commit(P.removeTask(plan,t.id),'已删除事项');
    });
    if (groupOnly) drawRows();
    update();
    if (!id && !groupOnly) $('titleField').focus({preventScroll:true});
  }

  function editMarker({id, day = P.columnDate(), at: atSeed, title: titleSeed = '', allowSwitch = false} = {}) {
    const M = window.Mobile;
    const {data:plan, icon, esc} = M;
    const existing = id ? (plan.markers || []).find(m => m.id === id) : null;
    if (id && !existing) return M.toast('找不到这个时间点');
    const baseAt = existing ? existing.at : (atSeed || M.defaultTime(day));
    let selectedColor = (existing ? existing.color : P.DEFAULT_MARKER_COLOR).toLowerCase();
    let dirty = false, busy = false;
    const isPreset = c => P.markerColors.some(item => item.color === c);
    const form = M.sheet({
      title: existing ? '编辑时间点' : '新建时间点',
      onSubmit: save,
      onCancel: () => !busy && (!dirty || M.confirm('放弃这次修改？','尚未保存的内容会丢失。','放弃修改')),
      html: `<div class="task-editor">
        ${!existing && allowSwitch ? `<div class="te-block te-kind"><div class="te-segment" role="group" aria-label="创建类型">
          <button type="button" data-entry-kind="task" aria-pressed="false">日程事项</button>
          <button type="button" data-entry-kind="marker" aria-pressed="true">时间点</button>
        </div></div>` : ''}
        <div class="te-block">
          <div class="te-line te-title">
            <input id="titleField" aria-label="时间点标题" placeholder="标记什么时刻？如演唱会开抢" maxlength="300" enterkeyhint="done" value="${esc(existing ? existing.title : titleSeed)}">
          </div>
          <div class="te-line te-dates"><span>时刻</span>
            ${dateInput('markerDate','时间点日期',baseAt.slice(0,10))}${timeInput('markerTime','时间点时刻',baseAt.slice(11))}
          </div>
          <p class="te-hint" id="markerNightHint" hidden></p>
        </div>
        <div class="te-block te-marker-colors">
          <p class="te-hint">线条颜色</p>
          <div class="te-marker-preview" id="markerPreview" style="--marker-color:${selectedColor}" aria-hidden="true">
            <span class="te-preview-line"></span>
            <span class="te-preview-tag"><i class="marker-dot"></i><time id="previewClock">${baseAt.slice(11)}</time><span id="previewTitle">${esc((existing ? existing.title : titleSeed).trim() || '时间点预览')}</span></span>
          </div>
          <div class="te-swatches">
            ${P.markerColors.map(c => `<label title="${c.name}"><input type="radio" name="markerColor" value="${c.color}" aria-label="${c.name}" ${selectedColor === c.color ? 'checked' : ''}><i style="--swatch:${c.color}">${icon('Check',16)}</i></label>`).join('')}
            <label class="te-custom-color${isPreset(selectedColor) ? '' : ' active'}" title="自定义颜色">
              <input type="color" id="markerCustomColor" aria-label="自定义颜色" value="${selectedColor}">
              <i style="--swatch:${selectedColor}">${icon('Pencil',14)}</i>
            </label>
          </div>
          <p class="te-hint">仅在时间表上用半透明横线标出，不进入待办，也不占用日程时段。</p>
        </div>
        ${existing ? `<button type="button" class="te-block te-action te-alert" id="deleteMarker">${icon('Trash2',18)}删除时间点</button>` : ''}
      </div>`
    });
    const $ = key => form.querySelector('#' + key);
    const all = s => [...form.querySelectorAll(s)];
    const titleField = $('titleField'), dateField = $('markerDate'), timeField = $('markerTime');
    const customInput = $('markerCustomColor'), customWrap = customInput.parentElement;
    function refresh() {
      const title = titleField.value.trim();
      const clk = timeField.value || '00:00';
      $('markerPreview').style.setProperty('--marker-color', selectedColor);
      $('previewClock').textContent = clk;
      $('previewTitle').textContent = title || '时间点预览';
      customWrap.querySelector('i').style.setProperty('--swatch', selectedColor);
      customWrap.classList.toggle('active', !isPreset(selectedColor));
      const d = dateField.value;
      const night = P.validDate(d) && clk.length === 5 && P.minute(clk) < P.START_MINUTE;
      $('markerNightHint').hidden = !night;
      if (night) $('markerNightHint').textContent = '凌晨时刻将显示在 ' + M.pretty(P.columnDate(d + 'T' + clk)) + ' 列的 24:00 下方';
    }
    form.querySelector('.task-editor').oninput = () => { dirty = true; refresh(); };
    for (const radio of all('[name=markerColor]')) radio.onchange = () => {
      selectedColor = radio.value;
      customInput.value = selectedColor;
      dirty = true;
      refresh();
    };
    customInput.oninput = () => {
      selectedColor = customInput.value.toLowerCase();
      for (const radio of all('[name=markerColor]')) radio.checked = radio.value === selectedColor;
      dirty = true;
      refresh();
    };
    for (const b of all('[data-entry-kind="task"]')) b.onclick = () => {
      const d = dateField.value, clk = timeField.value;
      const start = P.validDate(d) && clk ? d + 'T' + clk : baseAt;
      const draft = titleField.value;
      editTask({day, start});
      if (draft) form.querySelector('#titleField').value = draft;
    };
    async function save() {
      if (busy) return;
      if (M.data !== plan) return M.toast('数据有变动，请重新打开');
      const title = titleField.value.trim();
      if (!title) { titleField.focus(); return M.toast('请填写时间点名称'); }
      const d = dateField.value, clk = timeField.value;
      if (!P.validDate(d) || !clk) { dateField.focus(); return M.toast('请填写有效日期和时刻'); }
      const marker = {id: existing ? existing.id : P.id(), title, at: d + 'T' + clk, color: selectedColor};
      busy = true;
      try {
        if (!await M.change(P.putMarker(plan, marker), existing ? '已更新时间点' : '已添加时间点')) return;
        M.close();
        M.locate({start: marker.at, id: marker.id});
      } finally { busy = false; }
    }
    if (existing) $('deleteMarker').onclick = async () => {
      if (busy) return;
      if (!await M.confirm('删除时间点？', '将删除时间点「' + existing.title + '」。', '删除')) return;
      busy = true;
      try {
        if (await M.change(P.removeMarker(plan, existing.id), '已删除时间点')) M.close();
      } finally { busy = false; }
    };
    refresh();
    if (!existing) titleField.focus({preventScroll:true});
  }
  window.editTask = editTask;
  window.editMarker = editMarker;
})();
