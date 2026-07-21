const API_BASE = window.location.protocol === 'file:' ? 'http://127.0.0.1:3000' : '';
const PUBLIC_ROUTES = {
    app: '/workspace/clinic-hub-zd9q4s',
    login: '/acesso/entrar-zendoc-zd8c1t'
};
const APP_ENTRY_URL = API_BASE ? `${API_BASE}${PUBLIC_ROUTES.app}` : PUBLIC_ROUTES.app;

function apiUrl(path) {
    return `${API_BASE}${path}`;
}

function getDeviceFingerprint() {
    const storageKey = 'zendoc_device_fingerprint';
    let fingerprint = localStorage.getItem(storageKey) || '';
    if (!fingerprint) {
        fingerprint = globalThis.crypto?.randomUUID?.()
            || `device_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        localStorage.setItem(storageKey, fingerprint);
    }
    return fingerprint;
}

async function sha256(message) {
    const buf = new TextEncoder().encode(message);
    const hash = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function togglePassword() {
    const input = document.getElementById('password');
    const icon = document.getElementById('eyeIcon');
    if (input.type === 'password') {
        input.type = 'text';
        icon.classList.remove('fa-eye');
        icon.classList.add('fa-eye-slash');
    } else {
        input.type = 'password';
        icon.classList.remove('fa-eye-slash');
        icon.classList.add('fa-eye');
    }
}

function showToast(type, title, message) {
    const toast = document.getElementById('toast');
    const icon = document.getElementById('toastIcon');
    const titleEl = document.getElementById('toastTitle');
    const msgEl = document.getElementById('toastMessage');

    toast.className = 'fixed top-5 right-5 transform transition-transform duration-300 z-50 bg-white border-l-4 p-4 rounded shadow-lg flex items-center gap-3 min-w-[300px]';
    icon.className = 'fa-solid text-xl';

    if (type === 'success') {
        toast.classList.add('border-emerald-500');
        icon.classList.add('fa-circle-check', 'text-emerald-500');
    } else {
        toast.classList.add('border-red-500');
        icon.classList.add('fa-circle-exclamation', 'text-red-500');
    }

    titleEl.textContent = title;
    msgEl.textContent = message;
    toast.classList.remove('translate-x-full');
    setTimeout(() => toast.classList.add('translate-x-full'), 4000);
}

function setLoading(state) {
    const btn = document.getElementById('submitBtn');
    const text = document.getElementById('btnText');
    const loader = document.getElementById('btnLoader');
    btn.disabled = state;
    text.style.opacity = state ? '0' : '1';
    loader.style.display = state ? 'block' : 'none';
}

function getStoredSessionToken() {
    const stored = sessionStorage.getItem('zendoc_session') || localStorage.getItem('zendoc_session');
    if (!stored) return '';
    try {
        const session = JSON.parse(stored);
        return session?.token || session?.accessToken || '';
    } catch (_) {
        return '';
    }
}

async function fetchPlansForLogin() {
    const token = getStoredSessionToken();
    if (!token) return null;
    try {
        const res = await fetch(apiUrl('/api/subscription/plans'), {
            headers: { 'Authorization': 'Bearer ' + token }
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || 'Erro ao carregar planos');
        return data?.plans || [];
    } catch (_) {
        return null;
    }
}

function closeLoginPlanModal() {
    const modal = document.getElementById('login-plan-modal');
    if (modal) modal.remove();
}

async function startTrialCheckoutFromLogin(planKey) {
    const token = getStoredSessionToken();
    if (!token) {
        showToast('error', 'Sessão inválida', 'Faça login novamente para assinar.');
        return;
    }
    try {
        const res = await fetch(apiUrl('/api/subscription/convert-trial'), {
            method: 'POST',
            headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify({ plan: planKey })
        });
        const data = await res.json();
        if (data.checkoutUrl) {
            window.location.href = data.checkoutUrl;
            return;
        }
        showToast('error', 'Checkout indisponível', data.error || 'Não foi possível iniciar o pagamento.');
    } catch (e) {
        showToast('error', 'Falha no checkout', 'Erro de conexão ao iniciar o pagamento.');
    }
}

async function openPlanSelectionFromLogin() {
    closeLoginPlanModal();
    const plans = await fetchPlansForLogin();
    if (!plans || !plans.length) {
        showToast('error', 'Planos indisponíveis', 'Não foi possível carregar os planos.');
        return;
    }
    const modal = document.createElement('div');
    modal.id = 'login-plan-modal';
    modal.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,0.55);display:flex;align-items:center;justify-content:center;z-index:9999;padding:20px;';
    modal.innerHTML = `
        <div style="background:#fff;border-radius:16px;max-width:720px;width:100%;padding:24px;box-shadow:0 20px 50px rgba(15,23,42,0.2)">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px">
                <div>
                    <h3 style="font-size:18px;font-weight:700;color:#0f172a">Escolha seu plano</h3>
                    <p style="font-size:13px;color:#64748b">Selecione o plano para concluir a assinatura.</p>
                </div>
                <button onclick="closeLoginPlanModal()" style="border:none;background:#f1f5f9;width:36px;height:36px;border-radius:10px;font-size:18px;cursor:pointer;color:#64748b">×</button>
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px">
                ${plans.map((plan) => `
                    <div style="border:1px solid ${plan.recommended ? '#3b82f6' : '#e2e8f0'};border-radius:12px;padding:14px;background:${plan.recommended ? '#eff6ff' : '#fff'}">
                        <div style="font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.08em">${plan.name || plan.id}</div>
                        <div style="font-size:18px;font-weight:700;color:#0f172a;margin-top:6px">R$ ${plan.price || 0}/mês</div>
                        <div style="font-size:12px;color:#64748b;margin-top:6px">${plan.monthlyAttendances || '—'} atendimentos/mês</div>
                        <button onclick="startTrialCheckoutFromLogin('${plan.id}')" style="margin-top:12px;width:100%;padding:8px 10px;border:none;border-radius:10px;background:#1246F0;color:#fff;font-weight:600;font-size:13px;cursor:pointer">Assinar</button>
                    </div>
                `).join('')}
            </div>
        </div>
    `;
    document.body.appendChild(modal);
}

async function loginClinic(username, password, passwordHash) {
    const res = await fetch(apiUrl('/api/auth/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            loginUser: username,
            password,
            passwordHash,
            fingerprint: getDeviceFingerprint()
        })
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
        const error = new Error(data.error || 'Usuario ou senha incorretos.');
        error.status = res.status;
        error.source = 'clinic';
        throw error;
    }

    const session = {
        tenantId: data.tenantId,
        clinicName: data.clinicName,
        loginUser: username,
        role: 'clinic',
        actorRole: data.actorRole || 'chefe',
        actorUserId: data.actorUserId || null,
        actorUserName: data.actorName || username,
        actorUserEmail: data.actorEmail || '',
        actorDentistId: data.actorDentistId || null,
        actorDentistName: data.actorDentistName || null,
        sessionId: data.sessionId || (`sess_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`),
        token: data.accessToken || data.token,
        refreshToken: data.refreshToken || null,
        accessTokenExpiresAt: data.accessTokenExpiresAt || null,
        refreshTokenExpiresAt: data.refreshTokenExpiresAt || null,
        passwordRotationDue: data.passwordRotationDue === true
    };
    sessionStorage.setItem('zendoc_session', JSON.stringify(session));
    localStorage.setItem('zendoc_session', JSON.stringify(session));
    if (data.tenantId) localStorage.setItem('selectedTenant', data.tenantId);

    // Verificar status da assinatura
    const subStatus = data.subscriptionStatus || 'active';

    // Se trial ou grace, redirecionar normalmente mas com aviso
    if (subStatus === 'trial' || subStatus === 'grace') {
        sessionStorage.setItem('subStatusAlert', subStatus);
        sessionStorage.setItem('subEndDate', data.subscriptionEnd || '');
    }

    try {
        await fetch(apiUrl('/api/session/ping'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tenantId: data.tenantId, sessionId: session.sessionId, loginUser: username })
        });
    } catch (_) {}

    return data;
}

async function loginAdmin(email, password, passwordHash) {
    const res = await fetch(apiUrl('/api/auth/admin'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, passwordHash })
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
        const error = new Error(data.error || 'Credenciais de administrador invalidas.');
        error.status = res.status;
        error.source = 'admin';
        throw error;
    }
    const session = {
        role: 'admin',
        email,
        token: data.accessToken || data.token,
        refreshToken: data.refreshToken || null,
        accessTokenExpiresAt: data.accessTokenExpiresAt || null,
        refreshTokenExpiresAt: data.refreshTokenExpiresAt || null,
        sessionId: data.sessionId || null
    };
    sessionStorage.setItem('zendoc_session', JSON.stringify(session));
    localStorage.setItem('zendoc_session', JSON.stringify(session));
    localStorage.removeItem('adminSecret');
    return data;
}

async function handleLogin(event) {
    if (event?.preventDefault) event.preventDefault();

    const password = document.getElementById('password').value;
    if (!password || password.length < 6) {
        showToast('error', 'Senha invalida', 'A senha deve ter pelo menos 6 caracteres.');
        return;
    }

    setLoading(true);
    try {
        await new Promise((resolve) => setTimeout(resolve, 600));
        const passwordHash = await sha256(password);

        const rawUser = document.getElementById('username').value.trim();
        if (!rawUser) {
            showToast('error', 'Campo obrigatorio', 'Informe o usuario da conta.');
            return;
        }
        const isAdminPrefix = rawUser.toLowerCase().startsWith('admin:');
        if (!isAdminPrefix) {
            try {
                const data = await loginClinic(rawUser, password, passwordHash);
                if (data?.blocked) return;
                showToast('success', 'Login autorizado', `Redirecionando para ${data.clinicName}...`);
            } catch (clinicError) {
                const shouldTryAdmin = rawUser.includes('@') && clinicError?.status === 401;
                if (!shouldTryAdmin) throw clinicError;
                try {
                    await loginAdmin(rawUser.trim().toLowerCase(), password, passwordHash);
                    showToast('success', 'Admin autenticado', 'Redirecionando para o painel...');
                } catch (adminError) {
                    // Preserve o erro da clinica quando ambos os endpoints rejeitarem a senha.
                    if (adminError?.status === 401) throw clinicError;
                    throw adminError;
                }
            }
        } else {
            const email = rawUser.slice(6).trim().toLowerCase();
            if (!email || !email.includes('@')) {
                showToast('error', 'E-mail invalido', 'Informe um e-mail valido.');
                return;
            }
            await loginAdmin(email, password, passwordHash);
            showToast('success', 'Admin autenticado', 'Redirecionando para o painel...');
        }

        setTimeout(() => { window.location.href = APP_ENTRY_URL; }, 1200);
    } catch (error) {
        console.error('[Login]', error);
        const message = String(error?.message || '').trim();
        const isNetworkError = message.includes('Failed to fetch') || message.includes('NetworkError');
        if (isNetworkError) {
            showToast('error', 'Servidor indisponivel', `Inicie o sistema com "node server.js" e acesse via http://localhost:3000${PUBLIC_ROUTES.login}`);
            return;
        }
        if (error?.status === 401) {
            showToast('error', 'Senha incorreta', message || 'Usuario/e-mail ou senha incorretos.');
            return;
        }
        showToast('error', 'Acesso negado', message || 'Verifique suas credenciais.');
    } finally {
        setLoading(false);
    }
}

function initializeLoginPage() {
    const form = document.getElementById('loginForm');
    const passwordToggle = document.getElementById('passwordToggle');

    if (form) form.addEventListener('submit', handleLogin);
    if (passwordToggle) passwordToggle.addEventListener('click', togglePassword);
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeLoginPage);
} else {
    initializeLoginPage();
}
