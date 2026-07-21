(function () {
  'use strict';

  var pathParts = String(window.location.pathname || '').split('/').filter(Boolean);
  var tokenFromPath = (pathParts[0] === 'r' && pathParts[1]) ? decodeURIComponent(pathParts[1]) : '';
  var params = new URLSearchParams(window.location.search || '');
  var token = tokenFromPath || params.get('token') || '';
  var sig = params.get('sig') || '';
  var clinicParam = params.get('clinic_id') || params.get('clinic') || params.get('clinica_id') || '';

  var state = {
    clinicId: '',
    selectedRating: 0,
    hoverRating: 0,
    targetType: 'funcionario',
    targetId: '',
    allTargets: [],
    submitting: false,
    starsBuilt: false
  };

  var head = document.getElementById('review-clinic-head');
  var form = document.getElementById('review-form');
  var starsEl = document.getElementById('review-stars');
  var starLabelEl = document.getElementById('review-star-label');
  var commentEl = document.getElementById('review-comment');
  var targetSelect = document.getElementById('review-target');
  var patientEl = document.getElementById('review-patient');
  var authorEl = document.getElementById('review-author');
  var authorField = document.getElementById('review-author-field');
  var anonymousEl = document.getElementById('review-anonymous');
  var consentEl = document.getElementById('review-consent');
  var honeypotEl = document.getElementById('review-hp');
  var feedbackEl = document.getElementById('review-feedback');
  var submitBtn = document.getElementById('review-submit');
  var successOverlay = document.getElementById('review-success-overlay');
  var successIconEl = document.getElementById('review-success-icon');
  var newBtn = document.getElementById('review-new');

  function getRoleLabel(role) {
    var r = String(role || '').toLowerCase();
    if (r === 'dentista') return 'Dentista';
    if (r === 'secretaria') return 'Secretaria';
    if (r === 'chefe') return 'Chefe';
    return 'Funcionario';
  }

  function setFeedback(message, type) {
    if (!feedbackEl) return;
    feedbackEl.textContent = message || '';
    feedbackEl.classList.toggle('is-success', type === 'success');
    feedbackEl.classList.toggle('is-error', type === 'error');
  }

  function setError(fieldKey, message) {
    var el = document.querySelector('[data-error-for="' + fieldKey + '"]');
    if (el) el.textContent = message || '';
  }

  function clearErrors() {
    ['review-rating', 'review-comment', 'review-target', 'review-patient', 'review-author', 'review-consent']
      .forEach(function (k) { setError(k, ''); });
    setFeedback('', null);
  }

  function updateStarLabel() {
    if (!starLabelEl) return;
    var display = state.hoverRating > 0 ? state.hoverRating : state.selectedRating;
    starLabelEl.textContent = display ? (display + '/5') : '';
  }

  function updateStarsUI() {
    if (!starsEl) return;
    var buttons = starsEl.querySelectorAll('button.star');
    buttons.forEach(function (btn) {
      var num = Number(btn.dataset.star || '0');
      var active = state.hoverRating > 0 ? num <= state.hoverRating : num <= state.selectedRating;
      btn.classList.toggle('is-active', active);
      btn.classList.toggle('is-selected', num <= state.selectedRating);
      btn.setAttribute('aria-pressed', num === state.selectedRating ? 'true' : 'false');
    });
    updateStarLabel();
  }

  function buildStarsOnce() {
    if (!starsEl || state.starsBuilt) return;
    starsEl.innerHTML = '';
    for (var n = 1; n <= 5; n++) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'star';
      btn.dataset.star = String(n);
      btn.setAttribute('aria-pressed', 'false');
      btn.setAttribute('aria-label', n + ' estrela' + (n > 1 ? 's' : ''));
      btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.2l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.8 6.8 19.2l1-5.8-4.2-4.1 5.8-.8L12 3.2z"/></svg>';
      starsEl.appendChild(btn);
    }
    state.starsBuilt = true;
    updateStarsUI();
  }

  function renderTargets() {
    if (!targetSelect) return;
    targetSelect.innerHTML = '<option value="">Selecione o profissional avaliado</option>';
    state.allTargets.forEach(function (item) {
      var opt = document.createElement('option');
      opt.value = item.value;
      opt.textContent = item.name + ' - ' + item.roleLabel;
      targetSelect.appendChild(opt);
    });
  }

  function updateAnonymousState() {
    if (!anonymousEl || !authorField || !authorEl) return;
    var anon = anonymousEl.checked;
    authorField.classList.toggle('is-disabled', anon);
    authorEl.disabled = anon;
    if (anon) { authorEl.value = ''; setError('review-author', ''); }
  }

  function mountClinicHeader(data) {
    if (!head) return;
    var fallbackName = data.clinic_name || 'Clinica';
    head.textContent = '';
    head.innerHTML = '';
    var renderName = function () {
      head.innerHTML = '';
      var label = document.createElement('div');
      label.className = 'clinic-name';
      label.textContent = fallbackName;
      head.appendChild(label);
    };
    if (data.show_logo_on_review_page && data.review_page_logo_url) {
      var img = new Image();
      img.alt = 'Logo da clinica';
      img.src = data.review_page_logo_url;
      img.onload = function () {
        if (!head) return;
        head.innerHTML = '';
        head.appendChild(img);
      };
      img.onerror = function () {
        if (!head) return;
        renderName();
      };
      head.appendChild(img);
    } else {
      renderName();
    }
  }

  async function loadTokenInfo() {
    if (!token && !clinicParam) {
      setFeedback('Codigo da clinica nao informado.', 'error');
      if (submitBtn) submitBtn.disabled = true;
      return;
    }

    var qs = new URLSearchParams();
    if (token) {
      qs.set('token', token);
      if (sig) qs.set('sig', sig);
    } else if (clinicParam) {
      qs.set('clinic_id', clinicParam);
    }

    try {
      var res = await fetch('/api/public/reviews/token-info?' + qs.toString());
      var data = await res.json().catch(function () { return {}; });

      if (!res.ok || !data.ok) {
        var fallbackMsg = token ? 'Token invalido ou expirado.' : 'Clinica invalida ou nao encontrada.';
        setFeedback(data.error || fallbackMsg, 'error');
        if (submitBtn) submitBtn.disabled = true;
        return;
      }

      state.clinicId = data.clinic_id || clinicParam || '';
      mountClinicHeader(data);

      var employees = Array.isArray(data.employees) ? data.employees : [];
      state.allTargets = employees
        .filter(function (emp) { return emp && (emp.id || emp.userId); })
        .map(function (emp) {
          var role = String(emp.role || '').toLowerCase();
          var ttype = (role === 'dentista') ? 'dentista' : 'funcionario';
          var empId = emp.id || emp.userId || '';
          return {
            value: ttype + ':' + empId,
            name: emp.name || 'Profissional',
            roleLabel: getRoleLabel(emp.role)
          };
        });
      renderTargets();

      if (data.preferred_target && data.preferred_target.target_id) {
        var pt = data.preferred_target;
        var ptype = pt.target_type || 'dentista';
        var pid = pt.target_id || '';
        var pval = ptype + ':' + pid;
        if (targetSelect) targetSelect.value = pval;
        state.targetType = ptype;
        state.targetId = pid;
      }
    } catch (err) {
      setFeedback('Erro ao carregar informacoes da clinica.', 'error');
      if (submitBtn) submitBtn.disabled = true;
    }
  }

  function validateForm() {
    clearErrors();
    var ok = true;

    if (state.selectedRating < 1 || state.selectedRating > 5) {
      setError('review-rating', 'Selecione uma nota de 1 a 5.');
      ok = false;
    }

    var comment = String((commentEl && commentEl.value) || '').trim();
    if (!comment) {
      setError('review-comment', 'Conte como foi sua experiencia.');
      ok = false;
    }

    var selVal = String((targetSelect && targetSelect.value) || '').trim();
    if (!selVal) {
      setError('review-target', 'Selecione o profissional avaliado.');
      ok = false;
    }

    var anon = anonymousEl && anonymousEl.checked;
    var authorName = String((authorEl && authorEl.value) || '').trim();
    if (!anon && !authorName) {
      setError('review-author', 'Informe seu nome ou marque "Enviar anonimamente".');
      ok = false;
    }

    if (!consentEl || !consentEl.checked) {
      setError('review-consent', 'E necessario concordar para enviar a avaliacao.');
      ok = false;
    }

    if (honeypotEl && String(honeypotEl.value || '').trim()) {
      ok = false;
    }

    if (!ok) setFeedback('Revise os campos destacados.', 'error');
    return ok;
  }

  function buildPayload() {
    var comment = String((commentEl && commentEl.value) || '').trim();
    var patientNm = String((patientEl && patientEl.value) || '').trim();
    var anon = !!(anonymousEl && anonymousEl.checked);
    var authorName = String((authorEl && authorEl.value) || '').trim();
    var consent = !!(consentEl && consentEl.checked);
    var hp = String((honeypotEl && honeypotEl.value) || '').trim();

    var selVal = String((targetSelect && targetSelect.value) || '').trim();
    if (selVal && selVal.indexOf(':') !== -1) {
      var parts = selVal.split(':');
      state.targetType = parts[0] || state.targetType;
      state.targetId = parts[1] || state.targetId;
    }

    return {
      token: token || '',
      clinic_id: state.clinicId || '',
      target_type: state.targetType || 'funcionario',
      target_id: state.targetId || '',
      rating: state.selectedRating,
      comment: comment,
      author_name: anon ? '' : authorName,
      anonymous: anon,
      consent: consent,
      patient_name: patientNm || '',
      website: hp
    };
  }

  function showSuccess() {
    if (form) form.classList.add('hidden');
    if (successOverlay) successOverlay.classList.remove('hidden');
    if (successIconEl && !successIconEl.querySelector('svg') && !successIconEl.textContent.trim()) {
      successIconEl.textContent = 'OK';
    }
  }

  function resetForm() {
    if (commentEl) commentEl.value = '';
    if (patientEl) patientEl.value = '';
    if (authorEl) authorEl.value = '';
    if (consentEl) consentEl.checked = false;
    if (anonymousEl) anonymousEl.checked = false;
    state.selectedRating = 0;
    state.hoverRating = 0;
    if (targetSelect) targetSelect.value = '';
    updateAnonymousState();
    buildStarsOnce();
    updateStarsUI();
    clearErrors();
    if (successOverlay) successOverlay.classList.add('hidden');
    if (form) form.classList.remove('hidden');
  }

  async function submitReview(event) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    if (state.submitting) return;
    if (!validateForm()) return;

    var payload = buildPayload();

    state.submitting = true;
    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Enviando...'; }
    setFeedback('Enviando...', null);

    try {
      var res = await fetch('/api/reviews/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      var data = await res.json().catch(function () { return {}; });

      if (!res.ok || !data.ok || !data.review_id) {
        throw new Error(data.error || 'Falha ao enviar avaliacao. Tente novamente.');
      }

      showSuccess();
    } catch (err) {
      setFeedback(String(err.message || 'Erro ao enviar avaliacao.'), 'error');
    } finally {
      state.submitting = false;
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Enviar Avaliacao'; }
    }
  }

  buildStarsOnce();
  updateAnonymousState();
  loadTokenInfo();

  if (starsEl) {
    var resolveStarFromEvent = function (event) {
      var target = event && event.target ? event.target.closest('button.star') : null;
      if (!target || !starsEl.contains(target)) return null;
      var value = Number(target.dataset.star || '0');
      return value > 0 ? value : null;
    };

    starsEl.addEventListener('click', function (event) {
      var value = resolveStarFromEvent(event);
      if (!value) return;
      state.selectedRating = value;
      state.hoverRating = 0;
      updateStarsUI();
      setError('review-rating', '');
    });

    starsEl.addEventListener('touchstart', function (event) {
      var value = resolveStarFromEvent(event);
      if (!value) return;
      state.selectedRating = value;
      state.hoverRating = 0;
      updateStarsUI();
      setError('review-rating', '');
    }, { passive: true });

    starsEl.addEventListener('mousemove', function (event) {
      var value = resolveStarFromEvent(event);
      if (!value || value === state.hoverRating) return;
      state.hoverRating = value;
      updateStarsUI();
    });

    starsEl.addEventListener('focusin', function (event) {
      var value = resolveStarFromEvent(event);
      if (!value || value === state.hoverRating) return;
      state.hoverRating = value;
      updateStarsUI();
    });

    starsEl.addEventListener('mouseleave', function () {
      state.hoverRating = 0;
      updateStarsUI();
    });
  }

  if (anonymousEl) anonymousEl.addEventListener('change', updateAnonymousState);
  if (commentEl) commentEl.addEventListener('input', function () { setError('review-comment', ''); });
  if (patientEl) patientEl.addEventListener('input', function () { setError('review-patient', ''); });
  if (authorEl) authorEl.addEventListener('input', function () { setError('review-author', ''); });
  if (targetSelect) targetSelect.addEventListener('change', function () { setError('review-target', ''); });
  if (consentEl) consentEl.addEventListener('change', function () { setError('review-consent', ''); });
  if (form) form.addEventListener('submit', submitReview);
  if (newBtn) newBtn.addEventListener('click', resetForm);
})();
