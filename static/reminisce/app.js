(() => {
  'use strict';
  const clientId = '668026713538-k01pdeb0ijmqmiqqrqra65jme34jua3v.apps.googleusercontent.com';
  const $ = (id) => document.getElementById(id);
  const localDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  let month = localDate(new Date()).slice(0, 7);
  let selected = '';
  let token = '';
  let entries = new Map();
  let archiveMonths = [];
  let current = { text: '', photos: [] };
  let draftPhotos = [];
  let dirty = false;
  let letterDirty = false;
  let letterCurrent = null;
  let letterDraftId = '';
  let letterDraftPhotos = [];
  let letters = [];
  let busy = false;
  let photoIndex = 0;
  let lightboxPhotos = [];

  function status(message) {
    $('status').textContent = message;
    $('dialog-status').textContent = message;
    $('letter-status').textContent = message;
  }
  function setBusy(value, message = 'Loading memories…') {
    busy = value;
    $('processing-message').textContent = value ? message : '';
    $('processing-announcement').textContent = value ? message : $('status').textContent;
    $('processing-overlay').classList.toggle('is-visible', value);
    document.querySelector('main').inert = value;
    document.querySelector('main').setAttribute('aria-busy', String(value));
    document.querySelector('.topbar').inert = value;
    for (const id of ['signin', 'reconnect', 'signout', 'previous', 'next', 'today', 'year-select', 'other-year', 'go-year', 'cancel-year', 'day-previous', 'day-next', 'close', 'edit', 'cancel-edit', 'entry', 'photos', 'save']) $(id).disabled = value;
    $('calendar').querySelectorAll('button').forEach((button) => { button.disabled = value; });
    $('archive-years').querySelectorAll('button').forEach((button) => { button.disabled = value; });
  }
  function revokePhotos(photos) { photos.forEach((photo) => URL.revokeObjectURL(photo.url)); }
  function discardDraft() {
    const saved = new Set(current.photos.map((photo) => photo.url));
    revokePhotos(draftPhotos.filter((photo) => !saved.has(photo.url)));
    draftPhotos = [];
    dirty = false;
    $('memory-editor').hidden = true;
    $('memory-view').hidden = false;
  }
  function canDiscard() { return !(dirty || letterDirty) || confirm('Discard unsaved changes?'); }
  async function api(body) {
    const response = await fetch('/reminisce/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    return data;
  }
  async function photoBlob(scope, id, signal, letter = false) {
    const type = letter ? 'letter-photos' : 'photos';
    const response = await fetch(`/reminisce/api/${type}/${scope}/${id}`, {
      headers: { Authorization: `Bearer ${token}` }, signal,
    });
    if (!response.ok) throw new Error('Unable to load a photo. Try reconnecting Google.');
    return response.blob();
  }
  function renderCalendar() {
    const [year, m] = month.split('-').map(Number);
    $('month').textContent = new Date(year, m - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const calendar = $('calendar');
    calendar.replaceChildren();
    const first = new Date(year, m - 1, 1).getDay();
    for (let i = 0; i < first; i++) {
      const blank = document.createElement('span');
      blank.className = 'calendar-blank';
      blank.setAttribute('aria-hidden', 'true');
      calendar.append(blank);
    }
    const count = new Date(year, m, 0).getDate();
    const today = localDate(new Date());
    for (let day = 1; day <= count; day++) {
      const date = `${month}-${String(day).padStart(2, '0')}`;
      const entry = entries.get(date);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'day';
      button.dataset.date = date;
      button.disabled = busy;
      button.setAttribute('aria-label', `${date}${entry ? ', has a memory' : ', add a memory'}`);
      button.setAttribute('aria-pressed', String(date === selected));
      if (date === today) { button.classList.add('is-today'); button.setAttribute('aria-current', 'date'); }
      if (date === selected) button.classList.add('is-selected');
      const number = document.createElement('span');
      number.className = 'day-number';
      number.textContent = day;
      const marker = document.createElement('span');
      marker.className = 'day-marker';
      if (entry) {
        const dot = document.createElement('span');
        dot.className = 'entry-dot';
        dot.setAttribute('aria-hidden', 'true');
        marker.append(dot);
      }
      button.append(number, marker);
      button.addEventListener('click', () => openDate(date));
      calendar.append(button);
    }
  }
  async function fetchMonth(target) {
    const result = await api({ action: 'list', month: target });
    return new Map(result.dates.map((date) => [date, true]));
  }
  function updateArchiveSelection() {
    $('archive-years').querySelectorAll('button').forEach((button) => {
      if (button.dataset.month === month) button.setAttribute('aria-current', 'date');
      else button.removeAttribute('aria-current');
    });
  }
  function renderArchive(openYear) {
    const container = $('archive-years');
    const expanded = new Set([...container.querySelectorAll('details[open]')].map((item) => item.dataset.year));
    if (openYear) expanded.add(openYear);
    if (!container.childElementCount && archiveMonths.length) {
      const currentYear = month.slice(0, 4);
      expanded.add(archiveMonths.some((item) => item.startsWith(currentYear)) ? currentYear : archiveMonths[0].slice(0, 4));
    }
    container.replaceChildren();
    $('archive-empty').hidden = archiveMonths.length > 0;
    for (const year of [...new Set(archiveMonths.map((item) => item.slice(0, 4)))]) {
      const group = document.createElement('details');
      group.className = 'archive-year';
      group.dataset.year = year;
      group.open = expanded.has(year);
      const heading = document.createElement('summary');
      heading.textContent = year;
      group.append(heading);
      for (const item of archiveMonths.filter((value) => value.startsWith(year))) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'archive-month';
        button.dataset.month = item;
        button.disabled = busy;
        const [yearNumber, monthNumber] = item.split('-').map(Number);
        button.textContent = new Date(yearNumber, monthNumber - 1, 1).toLocaleDateString(undefined, { month: 'long' });
        button.addEventListener('click', () => openDate(`${item}-01`, { firstMemory: true }));
        group.append(button);
      }
      container.append(group);
    }
    updateArchiveSelection();
  }
  function showMonth(target, nextEntries) {
    month = target;
    entries = nextEntries;
    renderCalendar();
    updateArchiveSelection();
    syncYearPicker();
    $('other-year-form').hidden = true;
  }
  function syncYearPicker() {
    const picker = $('year-select');
    const currentYear = Number(month.slice(0, 4));
    const years = new Set([currentYear]);
    for (let year = 1900; year <= new Date().getFullYear() + 10; year++) years.add(year);
    for (const item of archiveMonths) years.add(Number(item.slice(0, 4)));
    picker.replaceChildren();
    for (const year of [...years].filter((value) => value >= 1000 && value <= 9999).sort((a, b) => b - a)) {
      const option = document.createElement('option');
      option.value = String(year);
      option.textContent = String(year);
      picker.append(option);
    }
    const other = document.createElement('option');
    other.value = 'other';
    other.textContent = 'Enter another year…';
    picker.append(other);
    picker.value = String(currentYear);
  }
  async function jumpToYear(year) {
    const monthNumber = Number(month.slice(5));
    const day = selected ? Number(selected.slice(-2)) : 1;
    const lastDay = new Date(year, monthNumber, 0).getDate();
    const date = `${year}-${month.slice(5)}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
    const opened = await openDate(date, { openSheet: false });
    syncYearPicker();
    if (opened) $('other-year-form').hidden = true;
  }
  function moveMonth(offset) {
    if (busy) return;
    const [year, m] = month.split('-').map(Number);
    const first = new Date(year, m - 1 + offset, 1);
    const day = selected ? Number(selected.slice(-2)) : 1;
    first.setDate(Math.min(day, new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()));
    openDate(localDate(first), { openSheet: false });
  }
  function renderView() {
    $('date-heading').textContent = new Date(`${selected}T12:00:00`).toLocaleDateString(undefined, {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    });
    renderMemoryGallery(current.photos);
    $('view-text').textContent = current.text;
    $('view-text').hidden = !current.text.trim();
    $('empty-memory').hidden = Boolean(current.text.trim() || current.photos.length);
    $('edit').firstChild.textContent = current.text.trim() || current.photos.length ? 'Edit memory ' : 'Add a memory ';
  }
  function renderMemoryGallery(photos) {
    const gallery = $('view-gallery');
    gallery.replaceChildren();
    if (!photos.length) return;
    let active = 0;
    const stage = document.createElement('div');
    stage.className = 'memory-photo-stage';
    const hero = document.createElement('button');
    hero.type = 'button';
    hero.className = 'memory-photo-hero';
    const image = document.createElement('img');
    image.alt = '';
    hero.append(image);
    hero.addEventListener('click', () => openLightbox(photos, active));
    stage.append(hero);
    gallery.append(stage);
    if (photos.length === 1) {
      image.src = photos[0].url;
      hero.setAttribute('aria-label', 'Open photo 1 of 1');
      return;
    }

    const counter = document.createElement('span');
    counter.className = 'memory-photo-count';
    counter.setAttribute('aria-live', 'polite');
    const previous = document.createElement('button');
    const next = document.createElement('button');
    for (const [button, label, symbol, position] of [
      [previous, 'Previous photo', '←', 'previous'],
      [next, 'Next photo', '→', 'next'],
    ]) {
      button.type = 'button';
      button.className = `memory-photo-arrow memory-photo-${position}`;
      button.setAttribute('aria-label', label);
      button.textContent = symbol;
    }
    stage.append(counter, previous, next);
    const strip = document.createElement('div');
    strip.className = 'memory-photo-strip';
    strip.setAttribute('role', 'group');
    strip.setAttribute('aria-label', 'Choose a photo');
    const thumbnails = photos.map((photo, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'memory-photo-thumbnail';
      button.setAttribute('aria-label', `Show photo ${index + 1} of ${photos.length}`);
      const thumb = document.createElement('img');
      thumb.src = photo.url;
      thumb.alt = '';
      button.append(thumb);
      button.addEventListener('click', () => selectPhoto(index));
      strip.append(button);
      return button;
    });
    gallery.append(strip);
    function selectPhoto(index) {
      active = index;
      image.src = photos[index].url;
      hero.setAttribute('aria-label', `Open photo ${index + 1} of ${photos.length}`);
      counter.textContent = `${index + 1} / ${photos.length}`;
      previous.disabled = index === 0;
      next.disabled = index === photos.length - 1;
      thumbnails.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
      const button = thumbnails[index];
      if (button.offsetLeft < strip.scrollLeft) strip.scrollLeft = button.offsetLeft;
      else if (button.offsetLeft + button.offsetWidth > strip.scrollLeft + strip.clientWidth) {
        strip.scrollLeft = button.offsetLeft + button.offsetWidth - strip.clientWidth;
      }
    }
    previous.addEventListener('click', () => selectPhoto(active - 1));
    next.addEventListener('click', () => selectPhoto(active + 1));
    selectPhoto(0);
  }
  function renderPhotoGallery(gallery, photos) {
    gallery.replaceChildren();
    photos.forEach((photo, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'view-photo';
      button.setAttribute('aria-label', `Open photo ${index + 1} of ${photos.length}`);
      const image = document.createElement('img');
      image.src = photo.url;
      image.alt = '';
      button.append(image);
      button.addEventListener('click', () => openLightbox(photos, index));
      gallery.append(button);
    });
  }
  function showLightboxPhoto() {
    $('lightbox-image').src = lightboxPhotos[photoIndex].url;
    $('lightbox-image').alt = `Photo ${photoIndex + 1} of ${lightboxPhotos.length}`;
    $('lightbox-count').textContent = `${photoIndex + 1} / ${lightboxPhotos.length}`;
    $('photo-previous').disabled = photoIndex === 0;
    $('photo-next').disabled = photoIndex === lightboxPhotos.length - 1;
  }
  function openLightbox(photos, index) {
    lightboxPhotos = photos;
    photoIndex = index;
    showLightboxPhoto();
    $('lightbox').showModal();
  }
  function movePhoto(offset) {
    const next = photoIndex + offset;
    if (next < 0 || next >= lightboxPhotos.length) return;
    photoIndex = next;
    showLightboxPhoto();
  }
  function renderEditor() {
    renderEditablePhotos($('gallery'), draftPhotos, current.photos, (photo) => {
      draftPhotos = draftPhotos.filter((item) => item.id !== photo.id);
      dirty = true;
      renderEditor();
    });
  }
  function renderEditablePhotos(gallery, photos, savedPhotos, onRemove) {
    gallery.replaceChildren();
    photos.forEach((photo) => {
      const wrapper = document.createElement('div');
      wrapper.className = 'photo';
      const image = document.createElement('img');
      image.src = photo.url;
      image.alt = 'Memory photo';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      remove.setAttribute('aria-label', 'Remove photo from entry');
      remove.addEventListener('click', () => {
        if (busy) return;
        if (!savedPhotos.some((item) => item.url === photo.url)) URL.revokeObjectURL(photo.url);
        onRemove(photo);
      });
      wrapper.append(image, remove);
      gallery.append(wrapper);
    });
  }
  async function fetchEntry(date) {
    const result = await api({ action: 'get', date });
    const photos = [];
    try {
      for (const id of result.photos) photos.push({ id, url: URL.createObjectURL(await photoBlob(date, id)) });
      return { text: result.text, photos };
    } catch (error) { revokePhotos(photos); throw error; }
  }
  async function openDate(date, { openSheet = true, firstMemory = false } = {}) {
    if (busy || !canDiscard()) return false;
    setBusy(true, 'Loading your memories…');
    try {
      const target = date.slice(0, 7);
      const nextEntries = target === month ? null : await fetchMonth(target);
      if (firstMemory) date = [...(nextEntries || entries).keys()].sort().at(-1) || date;
      const entry = await fetchEntry(date);
      discardDraft();
      revokePhotos(current.photos);
      current = entry;
      selected = date;
      if (nextEntries) showMonth(target, nextEntries);
      else renderCalendar();
      renderView();
      $('select-day').hidden = true;
      $('memory-content').hidden = false;
      if (openSheet) $('memory-panel').classList.add('is-open');
      status('');
      return true;
    } catch (error) { status(error.message); return false; }
    finally { setBusy(false); }
  }
  function moveDay(offset) {
    if (!selected) return;
    const date = new Date(`${selected}T12:00:00`);
    date.setDate(date.getDate() + offset);
    openDate(localDate(date));
  }
  function closeMemory() {
    if (busy || !canDiscard()) return;
    discardDraft();
    $('memory-panel').classList.remove('is-open');
    $('calendar').querySelector(`[data-date="${selected}"]`)?.focus();
  }
  function discardLetterDraft() {
    const saved = new Set((letterCurrent?.photos || []).map((photo) => photo.url));
    revokePhotos(letterDraftPhotos.filter((photo) => !saved.has(photo.url)));
    letterDraftPhotos = [];
    letterDraftId = '';
    letterDirty = false;
    $('letter-editor').hidden = true;
    $('letter-view').hidden = false;
    $('letter-content').hidden = !letterCurrent;
    $('letter-placeholder').hidden = Boolean(letterCurrent);
  }
  function resetLetters() {
    discardLetterDraft();
    revokePhotos(letterCurrent?.photos || []);
    letterCurrent = null;
    letters = [];
    $('letters-list').replaceChildren();
    $('letter-view-gallery').replaceChildren();
    $('letter-gallery').replaceChildren();
    $('letter-heading').textContent = '';
    $('letter-date').textContent = '';
    $('letter-view-text').textContent = '';
    $('letter-view-links').replaceChildren();
    $('letter-title').value = '';
    $('letter-text').value = '';
    $('letter-links').value = '';
    $('letter-content').hidden = true;
    $('letter-placeholder').hidden = false;
    $('letters-area').hidden = true;
    $('memories-area').hidden = false;
    $('memories-tab').setAttribute('aria-pressed', 'true');
    $('letters-tab').setAttribute('aria-pressed', 'false');
  }
  function renderLettersList() {
    const list = $('letters-list');
    list.replaceChildren();
    $('letters-empty').hidden = letters.length > 0;
    for (const letter of letters) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'letter-list-item';
      if (letter.id === letterCurrent?.id) button.setAttribute('aria-current', 'true');
      const title = document.createElement('span');
      title.className = 'letter-list-title';
      title.textContent = letter.title.trim() || 'Untitled letter';
      const date = document.createElement('span');
      date.className = 'letter-list-date';
      date.textContent = new Date(letter.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
      button.append(title, date);
      button.addEventListener('click', () => openLetter(letter.id));
      list.append(button);
    }
  }
  function renderLetter() {
    $('letter-heading').textContent = letterCurrent.title.trim() || 'Untitled letter';
    $('letter-date').textContent = new Date(letterCurrent.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
    $('letter-view-text').textContent = letterCurrent.text;
    $('letter-view-text').hidden = !letterCurrent.text.trim();
    renderPhotoGallery($('letter-view-gallery'), letterCurrent.photos);
    const links = $('letter-view-links');
    links.replaceChildren();
    if (letterCurrent.links.length) {
      const heading = document.createElement('h3');
      heading.textContent = 'Links';
      const list = document.createElement('ul');
      list.className = 'letter-links';
      for (const url of letterCurrent.links) {
        const item = document.createElement('li');
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.textContent = url;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        item.append(anchor);
        list.append(item);
      }
      links.append(heading, list);
    }
    $('letter-placeholder').hidden = true;
    $('letter-content').hidden = false;
    $('letter-editor').hidden = true;
    $('letter-view').hidden = false;
    renderLettersList();
  }
  function renderLetterEditor() {
    renderEditablePhotos($('letter-gallery'), letterDraftPhotos, letterCurrent?.photos || [], (photo) => {
      letterDraftPhotos = letterDraftPhotos.filter((item) => item.id !== photo.id);
      letterDirty = true;
      renderLetterEditor();
    });
  }
  async function openLetter(id) {
    if (busy || !canDiscard()) return;
    setBusy(true, 'Loading your letter…');
    const photos = [];
    try {
      const letter = await api({ action: 'letter-get', id });
      for (const photo of letter.photos) photos.push({ id: photo, url: URL.createObjectURL(await photoBlob(id, photo, undefined, true)) });
      discardLetterDraft();
      revokePhotos(letterCurrent?.photos || []);
      letterCurrent = { ...letter, photos };
      renderLetter();
      status('');
    } catch (error) {
      revokePhotos(photos);
      status(error.message);
    } finally { setBusy(false); }
  }
  async function showLetters() {
    if (busy || !canDiscard()) return;
    setBusy(true, 'Loading your letters…');
    try {
      const result = await api({ action: 'letters-list' });
      discardDraft();
      discardLetterDraft();
      letters = result.letters;
      renderLettersList();
      $('memories-area').hidden = true;
      $('letters-area').hidden = false;
      $('memories-tab').setAttribute('aria-pressed', 'false');
      $('letters-tab').setAttribute('aria-pressed', 'true');
      status('');
    } catch (error) { status(error.message); }
    finally { setBusy(false); }
  }
  function signIn() {
    if (token && !canDiscard()) return;
    if (!window.google?.accounts?.oauth2) { status('Google Sign-In is still loading. Please try again.'); return; }
    const client = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: 'openid email profile',
      callback: async (response) => {
        if (response.error) { status(response.error_description || response.error); return; }
        token = response.access_token;
        setBusy(true, 'Loading your memories…');
        try {
          const today = localDate(new Date());
          const targetMonth = today.slice(0, 7);
          const archive = await api({ action: 'archive' });
          const nextEntries = await fetchMonth(targetMonth);
          const entry = await fetchEntry(today);
          discardDraft();
          resetLetters();
          revokePhotos(current.photos);
          current = entry;
          selected = today;
          archiveMonths = archive.months;
          showMonth(targetMonth, nextEntries);
          renderArchive();
          renderView();
          $('select-day').hidden = true;
          $('memory-content').hidden = false;
          $('gate').hidden = true;
          $('app').hidden = false;
          $('signout').hidden = false;
          $('reconnect').hidden = false;
          status('');
        } catch (error) { token = ''; status(error.message); }
        finally { setBusy(false); }
      },
      error_callback: () => status('Google sign-in was cancelled or failed.'),
    });
    client.requestAccessToken({ prompt: 'select_account' });
  }
  $('signin').addEventListener('click', signIn);
  $('reconnect').addEventListener('click', signIn);
  $('letters-tab').addEventListener('click', () => { if ($('letters-area').hidden) showLetters(); });
  $('memories-tab').addEventListener('click', () => {
    if (!$('memories-area').hidden || busy || !canDiscard()) return;
    discardLetterDraft();
    $('letters-area').hidden = true;
    $('memories-area').hidden = false;
    $('letters-tab').setAttribute('aria-pressed', 'false');
    $('memories-tab').setAttribute('aria-pressed', 'true');
    status('');
  });
  $('new-letter').addEventListener('click', () => {
    if (busy || !canDiscard()) return;
    discardLetterDraft();
    letterDraftId = crypto.randomUUID();
    $('letter-title').value = '';
    $('letter-text').value = '';
    $('letter-links').value = '';
    $('letter-placeholder').hidden = true;
    $('letter-content').hidden = false;
    $('letter-view').hidden = true;
    $('letter-editor').hidden = false;
    renderLetterEditor();
    status('');
    $('letter-title').focus();
  });
  $('edit-letter').addEventListener('click', () => {
    letterDraftId = letterCurrent.id;
    letterDraftPhotos = [...letterCurrent.photos];
    $('letter-title').value = letterCurrent.title;
    $('letter-text').value = letterCurrent.text;
    $('letter-links').value = letterCurrent.links.join('\n');
    $('letter-view').hidden = true;
    $('letter-editor').hidden = false;
    renderLetterEditor();
    $('letter-text').focus();
  });
  $('cancel-letter').addEventListener('click', () => { if (!busy && canDiscard()) { discardLetterDraft(); status(''); } });
  for (const id of ['letter-title', 'letter-text', 'letter-links']) {
    $(id).addEventListener('input', () => { letterDirty = true; });
  }
  $('letter-photos').addEventListener('change', (event) => {
    const files = Array.from(event.target.files);
    event.target.value = '';
    uploadPhotos(files, letterDraftId, true, letterDraftPhotos, renderLetterEditor, () => { letterDirty = true; });
  });
  $('save-letter').addEventListener('click', async () => {
    if (busy || !letterDraftId) return;
    setBusy(true, 'Saving your letter…');
    try {
      const title = $('letter-title').value;
      const text = $('letter-text').value;
      const links = $('letter-links').value.split('\n').map((link) => link.trim()).filter(Boolean);
      if (!title.trim() && !text.trim() && !links.length && !letterDraftPhotos.length) throw new Error('Add some text, a photo, or a link before saving.');
      if (links.length > 50 || links.some((link) => {
        try { return link.length > 2048 || !['http:', 'https:'].includes(new URL(link).protocol); }
        catch { return true; }
      })) throw new Error('Enter up to 50 valid http or https links, one per line.');
      const letter = await api({ action: 'letter-save', id: letterDraftId, title, text, links, photos: letterDraftPhotos.map((photo) => photo.id) });
      const kept = new Set(letterDraftPhotos.map((photo) => photo.url));
      revokePhotos((letterCurrent?.photos || []).filter((photo) => !kept.has(photo.url)));
      letterCurrent = { ...letter, photos: [...letterDraftPhotos] };
      letterDraftPhotos = [];
      letterDraftId = '';
      letterDirty = false;
      letters = letters.filter((item) => item.id !== letter.id);
      letters.push({ id: letter.id, title: letter.title, createdAt: letter.createdAt, updatedAt: letter.updatedAt });
      letters.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
      renderLetter();
      status('Letter saved.');
    } catch (error) { status(error.message); }
    finally { setBusy(false); }
  });
  $('signout').addEventListener('click', () => {
    if (!canDiscard()) return;
    if (token && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(token, () => {});
    token = '';
    discardDraft();
    resetLetters();
    revokePhotos(current.photos);
    current = { text: '', photos: [] };
    entries = new Map();
    archiveMonths = [];
    $('archive-years').replaceChildren();
    $('archive-empty').hidden = true;
    selected = '';
    $('memory-panel').classList.remove('is-open');
    $('select-day').hidden = false;
    $('memory-content').hidden = true;
    $('calendar').replaceChildren();
    $('entry').value = '';
    $('gallery').replaceChildren();
    $('view-gallery').replaceChildren();
    $('view-text').textContent = '';
    $('app').hidden = true;
    $('signout').hidden = true;
    $('reconnect').hidden = true;
    $('gate').hidden = false;
    status('Signed out.');
  });
  $('previous').addEventListener('click', () => moveMonth(-1));
  $('next').addEventListener('click', () => moveMonth(1));
  $('year-select').addEventListener('change', (event) => {
    if (event.target.value === 'other') {
      $('other-year-form').hidden = false;
      $('other-year').focus();
      return;
    }
    const year = Number(event.target.value);
    event.target.value = month.slice(0, 4);
    $('other-year-form').hidden = true;
    jumpToYear(year);
  });
  $('other-year-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (!$('other-year').reportValidity()) return;
    jumpToYear(Number($('other-year').value));
  });
  $('cancel-year').addEventListener('click', () => {
    $('other-year-form').hidden = true;
    syncYearPicker();
    $('year-select').focus();
  });
  $('today').addEventListener('click', () => openDate(localDate(new Date())));
  $('day-previous').addEventListener('click', () => moveDay(-1));
  $('day-next').addEventListener('click', () => moveDay(1));
  $('close').addEventListener('click', closeMemory);
  $('lightbox-close').addEventListener('click', () => $('lightbox').close());
  $('photo-previous').addEventListener('click', () => movePhoto(-1));
  $('photo-next').addEventListener('click', () => movePhoto(1));
  $('lightbox').addEventListener('close', () => { $('lightbox-image').removeAttribute('src'); lightboxPhotos = []; });
  $('lightbox').addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      movePhoto(event.key === 'ArrowLeft' ? -1 : 1);
    }
  });
  document.addEventListener('keydown', (event) => {
    if ($('lightbox').open) return;
    if (event.key === 'Escape' && $('memory-panel').classList.contains('is-open') && window.matchMedia('(max-width: 760px)').matches) closeMemory();
  });
  $('edit').addEventListener('click', () => {
    draftPhotos = [...current.photos];
    $('entry').value = current.text;
    $('memory-view').hidden = true;
    $('memory-editor').hidden = false;
    renderEditor();
    $('entry').focus();
  });
  $('cancel-edit').addEventListener('click', () => { if (canDiscard()) discardDraft(); });
  $('entry').addEventListener('input', () => { dirty = true; });
  async function uploadPhotos(files, scope, letter, photos, render, markDirty) {
    if (!files.length) return;
    setBusy(true, 'Uploading photos…');
    let uploaded = 0;
    try {
      if (photos.length + files.length > 100) throw new Error('An entry can contain at most 100 photos.');
      if (files.some((file) => !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type) || file.size === 0 || file.size > 10 * 1024 * 1024)) {
        throw new Error('Choose non-empty JPEG, PNG, WebP or GIF photos up to 10 MB each.');
      }
      for (const file of files) {
        const id = crypto.randomUUID();
        const type = letter ? 'letter-photos' : 'photos';
        const response = await fetch(`/reminisce/api/${type}/${scope}/${id}`, {
          method: 'PUT', headers: { 'Content-Type': file.type, Authorization: `Bearer ${token}` }, body: file,
        });
        if (!response.ok) throw new Error('Photo upload failed.');
        photos.push({ id, url: URL.createObjectURL(file) });
        uploaded++;
        markDirty();
        render();
      }
      status(`Photos added. Save the ${letter ? 'letter' : 'memory'} to keep them.`);
    } catch (error) { status(uploaded ? `${error.message} ${uploaded} photo${uploaded === 1 ? '' : 's'} added; save to keep them.` : error.message); }
    finally { setBusy(false); }
  }
  $('photos').addEventListener('change', (event) => {
    const files = Array.from(event.target.files);
    event.target.value = '';
    uploadPhotos(files, selected, false, draftPhotos, renderEditor, () => { dirty = true; });
  });
  $('save').addEventListener('click', async () => {
    setBusy(true, 'Saving memory…');
    try {
      const text = $('entry').value;
      await api({ action: 'save', date: selected, text, photos: draftPhotos.map((photo) => photo.id) });
      const kept = new Set(draftPhotos.map((photo) => photo.url));
      revokePhotos(current.photos.filter((photo) => !kept.has(photo.url)));
      current = { text, photos: [...draftPhotos] };
      draftPhotos = [];
      dirty = false;
      $('memory-editor').hidden = true;
      $('memory-view').hidden = false;
      entries.set(selected, true);
      if (!archiveMonths.includes(month)) {
        archiveMonths.push(month);
        archiveMonths.sort().reverse();
        renderArchive(month.slice(0, 4));
      }
      renderView();
      renderCalendar();
      status('Memory saved.');
    } catch (error) { status(error.message); }
    finally { setBusy(false); }
  });
  window.addEventListener('beforeunload', (event) => {
    if (dirty || letterDirty || busy) { event.preventDefault(); event.returnValue = ''; }
  });
})();
