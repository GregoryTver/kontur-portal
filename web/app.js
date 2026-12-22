'use strict';

/* Учебный клиентский портал студии «Контур».
   Серверные адреса только те, что описаны в API.txt:
   POST /api/login, GET /api/me, POST /api/logout,
   GET /api/requests, POST /api/requests, GET /api/requests/{id}.
   Данные всегда берутся с сервера: ни демо-массивов, ни хранилища в браузере. */

const state = { user: null, requests: [], selected: null, createdId: null, lastStatus: null };

const LIMITS = {
  title: { low: 3, high: 80 },
  body: { low: 10, high: 2000 },
  text: { low: 1, high: 1000 }
};

// Пределы ожидания ответа. В тесте можно уменьшить через globalThis.__portalTimeoutMs.
const TIMEOUT_MS = Number(globalThis.__portalTimeoutMs) || 12000;
const MESSAGE_TIMEOUT_MS = Number(globalThis.__portalMessageTimeoutMs) || 20000;

// Действие, которое можно повторить после обычной сетевой ошибки,
// и запрос, который идёт прямо сейчас (чтобы не осталось вечной загрузки).
const retryState = { action: null, label: '', busy: false, busyKey: '', controller: null };

const labels = { new: 'Новая', in_progress: 'В работе', done: 'Готово' };

// Какому полю формы какой элемент соответствует — чтобы показать ошибку рядом с полем.
const fieldIds = {
  'login-form': { login: 'login', password: 'password' },
  'create-form': { title: 'title', body: 'body' },
  'message-form': { text: 'text' }
};

const $ = (id) => document.getElementById(id);
const dateText = (value) => new Date(value * 1000).toLocaleString('ru-RU');
const ruCount = (n, one, few, many) => {
  const tail = n % 100;
  if (tail >= 11 && tail <= 14) return n + ' ' + many;
  const last = n % 10;
  if (last === 1) return n + ' ' + one;
  if (last >= 2 && last <= 4) return n + ' ' + few;
  return n + ' ' + many;
};

function notice(text, isError) {
  const box = $('notice');
  box.textContent = text;
  box.dataset.error = String(Boolean(isError));
}

function hideRetry() {
  $('retry-row').hidden = true;
}

// Обычная сетевая ошибка или превышенное время ожидания — их можно повторить.
function isRetryable(error) {
  return Boolean(error) && (error.network === true || error.aborted === true);
}

function showRetry(label) {
  $('retry').textContent = label ? 'Повторить: ' + label : 'Повторить действие';
  $('retry-row').hidden = false;
}

function clearErrors() {
  document.querySelectorAll('.error').forEach((node) => { node.textContent = ''; });
}

function showError(formId, error) {
  const map = fieldIds[formId] || {};
  const box = error.field && map[error.field] ? $(map[error.field] + '-error') : $(formId + '-error');
  if (!box) {
    notice(error.message, true);
    return;
  }
  box.textContent = error.message;
  if (error.field && map[error.field]) $(map[error.field]).focus();
}

// Разбирает ответ сервера: успех, понятная ошибка или отсутствие связи.
async function apiRequest(path, body, signal) {
  const options = {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',   // cookie сеанса браузер отправляет и хранит сам
    cache: 'no-store',
    signal: signal,
    headers: {}
  };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch('/api' + path, options);
  } catch (error) {
    if (error && error.name === 'AbortError') {
      const stopped = new Error('Сервер не ответил за отведённое время. Проверьте, что окно с сервером открыто, и повторите действие.');
      stopped.aborted = true;
      throw stopped;
    }
    const lost = new Error('Нет связи с сервером. Проверьте, что окно с сервером открыто, и повторите действие.');
    lost.network = true;
    throw lost;
  }

  let data = null;
  try { data = await response.json(); } catch (error) { data = null; }

  if (!response.ok) {
    const failure = new Error((data && data.error) || 'Запрос не выполнен. Повторите попытку.');
    failure.field = data && data.field;
    failure.status = response.status;
    throw failure;
  }
  return data || {};
}

// У каждого запроса свой предел ожидания, поэтому при повторе отсчёт идёт заново.
// Новый запрос отменяет предыдущий незавершённый — так не остаётся бесконечной загрузки.
async function api(path, body, timeoutMs) {
  if (retryState.controller) retryState.controller.abort();
  const controller = new AbortController();
  retryState.controller = controller;
  const timer = setTimeout(() => {
    if (retryState.controller === controller) retryState.controller = null;
    controller.abort();
  }, timeoutMs || TIMEOUT_MS);
  try {
    return await apiRequest(path, body, controller.signal);
  } catch (error) {
    // 401 во время работы значит, что сеанс истёк или отозван:
    // кабинет закрываем и убираем показанные данные прошлого пользователя.
    if (error.status === 401 && path !== '/login') closeCabinet(error);
    throw error;
  } finally {
    clearTimeout(timer);
    if (retryState.controller === controller) retryState.controller = null;
  }
}

// Пока запрос выполняется, кнопка нажата быть не может, а после обычной сетевой
// ошибки появляется возможность повторить действие. Текст в формах не трогаем.
async function runAction(context, action) {
  const button = context.button;
  if (button) button.disabled = true;
  hideRetry();
  try {
    const result = await action();
    retryState.action = null;
    return result;
  } catch (error) {
    if (isRetryable(error)) {
      retryState.action = () => runAction(context, action);
      retryState.label = context.label || '';
      if (context.stateBox) context.stateBox.textContent = 'Не удалось выполнить: ' + error.message;
      notice((context.label ? 'Не удалось выполнить: ' + context.label + '. ' : '') + error.message, true);
      showRetry(context.label || '');
    }
    throw error;
  } finally {
    if (button) button.disabled = false;
  }
}

/* ---------- экраны ---------- */

function showPanel(name) {
  $('create-panel').hidden = name !== 'create';
  $('created-panel').hidden = name !== 'created';
  $('detail').hidden = name !== 'detail';
}

function closeCabinet(expired) {
  state.user = null;
  state.requests = [];
  state.selected = null;
  state.createdId = null;
  $('auth-view').hidden = false;
  $('dashboard').hidden = true;
  $('logout').hidden = true;
  $('identity').textContent = '';
  $('dash-title').textContent = 'Мои заявки';
  $('new-request').hidden = true;
  $('request-list').replaceChildren();
  $('list-state').textContent = '';
  $('filter').value = '';
  $('create-form').reset();
  $('message-form').reset();
  $('message-form').hidden = false;
  $('closed-note').hidden = true;
  $('messages').replaceChildren();
  $('history').replaceChildren();
  $('messages-state').textContent = '';
  $('history-state').textContent = '';
  $('detail-data').hidden = true;
  $('created-data').hidden = true;
  $('text').value = '';
  renderTextCounter();
  clearErrors();
  hideRetry();
  retryState.action = null;
  retryState.label = '';
  if (retryState.controller) {
    retryState.controller.abort();
    retryState.controller = null;
  }
  showPanel('');
  $('login-form').reset();
  // Пришли сюда из-за 401 — объясняем, что сеанс закончился и войти нужно снова.
  notice(expired ? 'Сеанс закончился. Войдите снова.' : '', Boolean(expired));
}

function enter(user) {
  state.user = user;
  state.requests = [];
  state.selected = null;
  $('auth-view').hidden = true;
  $('dashboard').hidden = false;
  $('logout').hidden = false;
  $('identity').textContent = user.role === 'operator' ? user.label + ' · оператор' : user.label;
  $('dash-title').textContent = user.role === 'operator' ? 'Заявки клиентов' : 'Мои заявки';
  $('new-request').hidden = user.role !== 'client';
  $('list-state').textContent = '';
  $('request-list').replaceChildren();
  showPanel('');
  $('password').value = '';   // пароль держим только в поле ввода и нигде не сохраняем
  renderTextCounter();
}

/* ---------- список заявок ---------- */

function badge(status) {
  const span = document.createElement('span');
  span.className = 'badge';
  span.dataset.status = status;
  span.textContent = labels[status] || status;
  return span;
}

function renderList() {
  const list = $('request-list');
  list.replaceChildren();
  const filter = $('filter').value;
  const visible = state.requests.filter((item) => !filter || item.status === filter);

  if (!visible.length) {
    $('list-state').textContent = state.requests.length
      ? 'С выбранным статусом заявок нет. Выберите «Все статусы», чтобы увидеть остальные.'
      : (state.user && state.user.role === 'client'
        ? 'Заявок пока нет. Нажмите «Новая заявка», чтобы описать первую задачу.'
        : 'Заявок пока нет.');
    return;
  }

  $('list-state').textContent = 'Показано: ' + ruCount(visible.length, 'заявка', 'заявки', 'заявок')
    + (filter ? ' с этим статусом' : '');

  for (const item of visible) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'request-item';
    button.setAttribute('aria-current', String(item.id === state.selected));

    const title = document.createElement('strong');
    title.textContent = '#' + item.id + ' · ' + item.title;

    const meta = document.createElement('small');
    meta.textContent = (state.user.role === 'operator' ? item.owner_label + ' · ' : '') + 'обновлено ' + dateText(item.updated_at);

    button.append(title, badge(item.status), meta);
    button.addEventListener('click', () => { openRequest(item.id); });
    list.append(button);
  }
}

async function loadRequests() {
  const data = await api('/requests');
  state.requests = data.requests || [];
  renderList();
}

async function refresh(silent) {
  const button = $('refresh');
  $('list-state').textContent = 'Загружаем список заявок…';
  await runAction({ button: button, label: 'обновить список', stateBox: $('list-state') }, async () => {
    await loadRequests();
    if (state.selected && state.requests.some((item) => item.id === state.selected)) {
      await loadRequest(state.selected, true);
    }
    if (!silent) {
      notice(state.requests.length
        ? 'Данные обновлены. Заявок в списке: ' + state.requests.length + '.'
        : 'Данные обновлены. Заявок пока нет.');
    }
  }).catch(() => {});
}

/* ---------- просмотр одной заявки ---------- */

// История статусов: номер этапа, кто его поставил и когда.
function renderHistory(history) {
  const list = $('history');
  list.replaceChildren();
  const entries = history || [];
  if (!entries.length) {
    $('history-state').textContent = 'История статусов пуста.';
    return;
  }
  $('history-state').textContent = '';
  entries.forEach((entry, index) => {
    const item = document.createElement('li');
    const number = document.createElement('span');
    number.className = 'step-number';
    number.textContent = index + 1 + '.';
    const text = document.createElement('span');
    text.textContent = (labels[entry.status] || entry.status) + ' · ' + entry.actor_label + ' · ' + dateText(entry.created_at);
    item.append(number, text);
    list.append(item);
  });
}

// Переписка: автор, текст и время. Текст вставляется как текст, а не как HTML.
function renderMessages(messages) {
  const box = $('messages');
  box.replaceChildren();
  const list = messages || [];
  if (!list.length) {
    $('messages-state').textContent = 'Сообщений пока нет. Можно задать вопрос по этой заявке.';
    return;
  }
  $('messages-state').textContent = 'Сообщений: ' + list.length + '.';
  for (const message of list) {
    const article = document.createElement('article');
    article.className = 'message';
    article.dataset.role = message.author_role;

    const author = document.createElement('strong');
    author.textContent = message.author_label + (message.author_role === 'operator' ? ' · оператор' : '');

    const text = document.createElement('p');
    text.textContent = message.text;   // только textContent: HTML не исполняется

    const time = document.createElement('small');
    time.textContent = dateText(message.created_at);

    article.append(author, text, time);
    box.append(article);
  }
}

function showRequest(data) {
  const request = data.request;
  state.selected = request.id;
  showPanel('detail');
  $('detail-title').textContent = '#' + request.id + ' · ' + request.title;
  $('detail-status').textContent = labels[request.status] || request.status;
  $('detail-status').dataset.status = request.status;
  $('detail-owner').textContent = 'Заявитель: ' + request.owner_label;
  $('detail-time').textContent = 'Создана: ' + dateText(request.created_at) + ' · обновлена: ' + dateText(request.updated_at);
  $('detail-body').textContent = request.body;

  renderHistory(data.history);
  renderMessages(data.messages);

  // Завершённая заявка: форма скрыта, переписка только для чтения.
  // Текст в поле стираем лишь при самом переходе в «Готово», чтобы не потерять набранное.
  const closed = request.status === 'done';
  const justClosed = closed && state.lastStatus !== 'done';
  state.lastStatus = request.status;
  $('message-form').hidden = closed;
  $('closed-note').hidden = !closed;
  if (justClosed) $('text').value = '';
  renderTextCounter();

  $('detail-state').textContent = '';
  $('detail-data').hidden = false;
  renderList();
}

async function loadRequest(id, keepMessage) {
  if (!keepMessage) {
    showPanel('detail');
    $('detail-title').textContent = 'Заявка #' + id;
    $('detail-status').textContent = '';
    $('detail-status').dataset.status = '';
    $('detail-data').hidden = true;
    $('detail-state').textContent = 'Загружаем заявку…';
  }
  try {
    const data = await api('/requests/' + id);
    showRequest(data);
    return data;
  } catch (error) {
    if (error.status === 401) return null;   // кабинет уже закрыт и очищен
    if (error.status === 404) {
      $('detail-state').textContent = 'Заявка недоступна: её нет или она принадлежит другому клиенту.';
      return null;
    }
    $('detail-state').textContent = 'Не удалось открыть заявку. ' + error.message;
    // При обычной сетевой ошибке даём повторить открытие без перезагрузки страницы.
    if (isRetryable(error)) {
      retryState.action = () => loadRequest(id, keepMessage);
      retryState.label = 'открыть заявку';
      showRetry('открыть заявку');
    }
    return null;
  }
}

function openRequest(id) {
  state.selected = id;
  renderList();
  return loadRequest(id, false);
}

/* ---------- новая заявка ---------- */

function validateCreateForm() {
  const title = $('title').value.trim();
  const body = $('body').value.trim();

  if (!title) {
    showError('create-form', { message: 'Введите тему заявки.', field: 'title' });
    return null;
  }
  if (title.length < LIMITS.title.low || title.length > LIMITS.title.high) {
    showError('create-form', { message: 'Тема должна быть от 3 до 80 символов, сейчас ' + title.length + '.', field: 'title' });
    return null;
  }
  if (!body) {
    showError('create-form', { message: 'Опишите, что нужно сделать.', field: 'body' });
    return null;
  }
  if (body.length < LIMITS.body.low || body.length > LIMITS.body.high) {
    showError('create-form', { message: 'Описание должно быть от 10 до 2000 символов, сейчас ' + body.length + '.', field: 'body' });
    return null;
  }
  return { title: title, body: body };
}

function openCreateForm() {
  state.selected = null;
  showPanel('create');
  renderList();
  clearErrors();
  $('title').focus();
}

$('create-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  clearErrors();
  notice('');

  const values = validateCreateForm();
  if (!values) return;

  runAction({ button: form.querySelector('button'), label: 'сохранить заявку' }, async () => {
    const errorBox = $('create-form-error');
    errorBox.textContent = 'Сохраняем заявку…';
    try {
      // Владельца и статус не передаём: их задаёт сервер.
      // values посчитаны один раз, поэтому повтор отправит тот же текст.
      const created = await api('/requests', { title: values.title, body: values.body });
      errorBox.textContent = '';
      await afterCreate(created.id);
    } catch (error) {
      // Введённый текст остаётся в полях, чтобы не набирать заново.
      errorBox.textContent = '';
      if (error.status !== 401) showError('create-form', error);
      throw error;
    }
  }).catch(() => {});
});

async function afterCreate(id) {
  state.createdId = id;
  const data = await loadRequest(id, false).catch(() => null);
  const request = data ? data.request : null;
  showPanel('created');
  const box = $('created-state');
  if (!request) {
    box.textContent = 'Заявка #' + id + ' сохранена, но открыть её сейчас не удалось. Нажмите «Обновить» в кабинете.';
    $('created-data').hidden = true;
  } else {
    box.textContent = 'Заявка сохранена на сервере.';
    $('created-id').textContent = '#' + request.id;
    $('created-title').textContent = request.title;
    $('created-status').textContent = labels[request.status] || request.status;
    $('created-status').dataset.status = request.status;
    $('created-body').textContent = request.body;
    $('created-data').hidden = false;
  }
  $('create-form').reset();
  // Заявка уже создана: сбой обновления списка не должен выглядеть как неудача сохранения.
  await loadRequests().catch(() => null);
  notice('Заявка #' + id + ' сохранена. Номер показан на карточке.');
}

/* ---------- переписка: отправка сообщения ---------- */

// Длина считается после удаления пробелов по краям — так же, как на сервере.
function renderTextCounter() {
  const length = $('text').value.trim().length;
  const hint = LIMITS.text;
  $('text-hint').textContent = 'От ' + hint.low + ' до ' + hint.high + ' символов. Сейчас: ' + length + '.'
    + (length > hint.high ? ' Слишком длинное сообщение.' : '')
    + ' Текст показывается как обычный текст, а не как код страницы.';
}

$('text').addEventListener('input', renderTextCounter);

$('message-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  clearErrors();
  notice('');

  const id = state.selected;
  if (!id) {
    showError('message-form', { message: 'Сначала выберите заявку в списке.' });
    return;
  }

  const text = $('text').value.trim();
  if (!text) {
    showError('message-form', { message: 'Введите текст сообщения.', field: 'text' });
    return;
  }
  if (text.length > LIMITS.text.high) {
    showError('message-form', {
      message: 'Сообщение должно быть от 1 до 1000 символов, сейчас ' + text.length + '.',
      field: 'text'
    });
    return;
  }

  runAction({
    button: form.querySelector('button'),
    label: 'отправить сообщение',
    stateBox: $('text-error')
  }, async () => {
    try {
      await api('/requests/' + id + '/messages', { text: text }, MESSAGE_TIMEOUT_MS);
      // Очищаем поле только после успешного сохранения — иначе текст потерялся бы.
      $('text').value = '';
      renderTextCounter();
      await loadRequest(id, true);
      notice('Сообщение сохранено.');
    } catch (error) {
      // Введённый текст остаётся в поле, чтобы не набирать заново.
      if (error.status === 401) return;
      if (error.status === 409) {
        await loadRequest(id, true);
        showError('message-form', { message: error.message });
      } else if (error.status === 404) {
        showError('message-form', { message: 'Заявка недоступна: сообщение отправить нельзя.' });
      } else if (!isRetryable(error)) {
        showError('message-form', error);
      }
      throw error;
    }
  }).catch(() => {});
});

/* ---------- кнопки кабинета ---------- */

$('new-request').addEventListener('click', () => {
  closeCreatedAndDetail();
  openCreateForm();
});

$('refresh').addEventListener('click', () => { refresh().catch(() => {}); });

// Повтор последнего действия после обычной сетевой ошибки.
$('retry').addEventListener('click', () => {
  const action = retryState.action;
  retryState.action = null;
  hideRetry();
  if (!action) return;
  Promise.resolve()
    .then(action)
    .catch(() => {});
});

$('filter').addEventListener('change', renderList);

function closeCreatedAndDetail() {
  $('created-panel').hidden = true;
  $('detail').hidden = true;
}

$('created-open').addEventListener('click', () => {
  if (!state.createdId) return;
  closeCreatedAndDetail();
  openRequest(state.createdId);
});

$('created-new').addEventListener('click', () => {
  closeCreatedAndDetail();
  openCreateForm();
});

/* ---------- вход и выход ---------- */

$('login-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  clearErrors();
  notice('');

  const login = $('login').value.trim();
  const password = $('password').value;
  if (!login) {
    showError('login-form', { message: 'Введите логин, например client-a.', field: 'login' });
    return;
  }
  if (!password) {
    showError('login-form', { message: 'Введите пароль, который задали при запуске сервера.', field: 'password' });
    return;
  }

  runAction({ button: form.querySelector('button'), label: 'войти' }, async () => {
    try {
      const data = await api('/login', { login: login, password: password });
      enter(data.user);
      await refresh(true);
      notice('Вход выполнен. Здравствуйте, ' + data.user.label + '. Заявок в списке: ' + state.requests.length + '.');
    } catch (error) {
      if (error.status === 401) {
        // Пароль остаётся в форме, чтобы можно было исправить и попробовать снова.
        showError('login-form', { message: 'Не удалось войти. Проверьте логин и пароль.' });
        return;
      }
      if (!isRetryable(error) && error.status !== 401) showError('login-form', error);
      throw error;
    }
  }).catch(() => {});
});
$('logout').addEventListener('click', async () => {
  await runAction({ button: $('logout'), label: 'выйти' }, async () => {
    try {
      await api('/logout', {});
      notice('Вы вышли из портала. Сеанс отозван на сервере.');
    } catch (error) {
      // Даже если сервер не ответил, показывать кабинет дальше нельзя.
      notice('Выход: ' + error.message, true);
    }
    closeCabinet();
    $('login').focus();
  }).catch(() => {});
});

/* ---------- старт: сначала проверяем, есть ли действующий сеанс ---------- */

closeCabinet();
checkSession();

async function checkSession() {
  try {
    const data = await api('/me');
    enter(data.user);
    await refresh(true);
  } catch (error) {
    // 401 — обычная ситуация «входа ещё нет»: просто показываем форму.
    closeCabinet();
    if (error.status === 401) return;
    notice(error.message, true);
    if (isRetryable(error)) {
      retryState.action = checkSession;
      retryState.label = 'проверить сеанс';
      showRetry('проверить сеанс');
    }
  }
}

/* Небольшая зацепка для автотеста: в браузере она не используется. */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    state: state,
    api: function (path, body, timeoutMs) { return api(path, body, timeoutMs); },
    enter: enter,
    closeCabinet: closeCabinet,
    loadRequest: loadRequest,
    refresh: refresh,
    validateCreateForm: validateCreateForm,
    isRetryable: isRetryable
  };
}
