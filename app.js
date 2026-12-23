/* ===================================================
   StaffSync — Application Logic (Supabase Backend)
   =================================================== */

(function () {
    'use strict';

    // ─── Supabase Client ────────────────────────────────
    const SUPABASE_URL = 'https://dkroffwlvegsrkjowljb.supabase.co';
    const SUPABASE_KEY = 'sb_publishable_SZJEfW2zbYx4kiLwyqxdKg_VNONEVwA';
    const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

    // ─── Constants ──────────────────────────────────────
    const AUTO_CLOCK_OUT_MS = 8 * 60 * 60 * 1000; // 8 hours in ms

    // ─── Helpers ────────────────────────────────────────
    const $ = (sel) => document.querySelector(sel);
    const $$ = (sel) => document.querySelectorAll(sel);

    // ─── Email notification stub (not yet implemented) ──
    function sendClockNotificationEmail(userId, companyId, type, branch, time) {
        // Placeholder — email integration not yet connected
        console.log(`[notify] User ${userId} clocked ${type} at ${branch} (${time})`);
    }

    // ─── Session (localStorage for current user ID) ─────
    function setSession(user) { localStorage.setItem('ss_session', JSON.stringify(user)); }
    function getSession() { try { return JSON.parse(localStorage.getItem('ss_session')); } catch { return null; } }
    function clearSession() { localStorage.removeItem('ss_session'); }

    // ─── Push / Background Notifications ────────────────
    // Multi-layer approach:
    //  1. Ask permission on login
    //  2. Show native OS notification from in-page poll (when tab not focused)
    //  3. Service worker polls Supabase independently when page is closed

    let _notifPermissionGranted = false;

    async function setupPushNotifications(session) {
        if (!('Notification' in window)) return;

        let permission = Notification.permission;
        if (permission === 'default') {
            permission = await Notification.requestPermission();
        }
        _notifPermissionGranted = (permission === 'granted');

        if (!_notifPermissionGranted) return;

        // Save session info to localStorage for the SW to read directly
        // (avoids postMessage race conditions on first load)
        try {
            localStorage.setItem('ss_notif_session', JSON.stringify({
                id: session.id,
                company_id: session.company_id,
                lastChecked: new Date().toISOString()
            }));
        } catch (e) {}

        // Tell the service worker about the session too
        if ('serviceWorker' in navigator) {
            try {
                const reg = await navigator.serviceWorker.ready;
                const sw = reg.active || reg.waiting || reg.installing;
                if (sw) {
                    sw.postMessage({ type: 'SET_SESSION', session });
                }
            } catch (e) {}
        }
    }

    async function clearPushSession() {
        localStorage.removeItem('ss_notif_session');
        localStorage.removeItem('ss_notif_last_seen');
        if ('serviceWorker' in navigator) {
            try {
                const reg = await navigator.serviceWorker.ready;
                if (reg.active) reg.active.postMessage({ type: 'CLEAR_SESSION' });
            } catch (e) {}
        }
    }

    // Show a native OS notification popup
    function fireNativeNotification(title, body, tag) {
        if (!_notifPermissionGranted || Notification.permission !== 'granted') return;
        try {
            if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
                // Use SW to show notification (works more reliably)
                navigator.serviceWorker.controller.postMessage({
                    type: 'SHOW_NOTIFICATION',
                    title,
                    body,
                    tag: tag || 'staffsync-notif'
                });
            } else {
                // Fallback: direct Notification API
                new Notification(title, { body, icon: './logo.png', tag: tag || 'staffsync-notif' });
            }
        } catch (e) {
            console.log('[Notif] Could not fire notification:', e);
        }
    }



    // ─── Toast ──────────────────────────────────────────
    let toastTimer;
    function toast(msg, type = 'success') {
        const el = $('#toast');
        el.textContent = msg;
        el.className = 'toast ' + type;
        clearTimeout(toastTimer);
        requestAnimationFrame(() => el.classList.add('show'));
        toastTimer = setTimeout(() => el.classList.remove('show'), 3000);
    }

    // ─── View Router ────────────────────────────────────
    function showView(id) {
        $$('section').forEach(s => s.classList.remove('active'));
        const target = $('#' + id);
        if (target) target.classList.add('active');
    }

    // ─── Tab Router ─────────────────────────────────────
    function initTabs(section) {
        const links = section.querySelectorAll('.nav-link[data-tab]');
        links.forEach(link => {
            link.addEventListener('click', (e) => {
                e.preventDefault();
                const tab = link.dataset.tab;
                links.forEach(l => l.classList.remove('active'));
                link.classList.add('active');
                section.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
                const targetTab = section.querySelector('#tab-' + tab);
                if (targetTab) targetTab.classList.add('active');

                const titleEl = section.querySelector('.dashboard-header h2');
                if (titleEl) {
                    if (tab.includes('notifications')) {
                        titleEl.textContent = 'Notifications';
                    } else {
                        const cleanText = link.textContent.replace(/[\uE000-\uF8FF]|\uD83C[\uDC00-\uDFFF]|\uD83D[\uDC00-\uDFFF]|[\u2580-\u27BF]|\uD83E[\uDD10-\uDDFF]/g, '').trim();
                        titleEl.textContent = cleanText || 'Dashboard';
                    }
                }

                // Close dropdown immediately after routing
                document.querySelectorAll('.dropdown-menu').forEach(menu => menu.classList.remove('active'));
            });
        });
    }

    // ─── Live Clock ─────────────────────────────────────
    function startLiveClock() {
        function tick() {
            const now = new Date();
            const timeStr = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
            const dateStr = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
            const clockEl = $('#live-clock');
            const dateEl = $('#live-date');
            if (clockEl) clockEl.textContent = timeStr;
            if (dateEl) dateEl.textContent = dateStr;
        }
        tick();
        setInterval(tick, 1000);
    }

    // ─── Format helpers ─────────────────────────────────
    function formatHours(ms) {
        if (!ms || ms < 0) return '0h 0m';
        const totalMin = Math.floor(ms / 60000);
        const h = Math.floor(totalMin / 60);
        const m = totalMin % 60;
        return `${h}h ${m}m`;
    }

    function formatTime(iso) {
        if (!iso) return '—';
        return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    }

    // ─── Avatar Helpers ─────────────────────────────────
    function setAvatar(selector, user) {
        const el = $(selector);
        if (!el) return;
        if (user.profile_image) {
            el.innerHTML = `<img src="${user.profile_image}" style="width:100%;height:100%;object-fit:cover;border-radius:50%;">`;
        } else {
            el.textContent = user.name.charAt(0).toUpperCase();
        }
    }

    function setAvatarLarge(selector, user) {
        const el = $(selector);
        if (!el) return;
        if (user.profile_image) {
            el.innerHTML = `<img src="${user.profile_image}" style="width:100%;height:100%;object-fit:cover;border-radius:50%;">`;
        } else {
            el.textContent = user.name.charAt(0).toUpperCase();
        }
    }

    async function handleProfileUpload(e, user, sidebarSel, largeSel) {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = async (ev) => {
            // Compress via canvas
            const img = new Image();
            img.onload = async () => {
                const canvas = document.createElement('canvas');
                const MAX = 200;
                const ratio = Math.min(MAX / img.width, MAX / img.height);
                canvas.width = img.width * ratio;
                canvas.height = img.height * ratio;
                canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
                const compressed = canvas.toDataURL('image/jpeg', 0.75);
                // Save to DB
                const { error } = await sb.from('users').update({ profile_image: compressed }).eq('id', user.id);
                if (error) { toast('Upload failed', 'error'); return; }
                user.profile_image = compressed;
                const session = getSession();
                if (session) { session.profile_image = compressed; setSession(session); }
                // Update UI
                const sidebarEl = $(sidebarSel);
                if (sidebarEl) sidebarEl.innerHTML = `<img src="${compressed}" style="width:100%;height:100%;object-fit:cover;border-radius:50%;">`;
                const largeEl = $(largeSel);
                if (largeEl) largeEl.innerHTML = `<img src="${compressed}" style="width:100%;height:100%;object-fit:cover;border-radius:50%;">`;
                toast('Profile picture updated! 🎉');
            };
            img.src = ev.target.result;
        };
        reader.readAsDataURL(file);
    }

    function formatCurrency(val) {
        return '£' + Number(val).toFixed(2);
    }

    function formatDate(iso) {
        if (!iso) return '—';
        return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    }

    function generateCompanyCode(name) {
        const prefix = name.replace(/[^A-Z]/gi, '').slice(0, 4).toUpperCase() || 'COMP';
        const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
        return prefix + '-' + rand;
    }

    // ─── Date range helpers ─────────────────────────────
    function startOfDay(d) {
        const r = new Date(d); r.setHours(0, 0, 0, 0); return r;
    }
    function startOfWeek(d) {
        const r = new Date(d);
        const day = r.getDay();
        const diff = day === 0 ? 6 : day - 1;
        r.setDate(r.getDate() - diff);
        r.setHours(0, 0, 0, 0);
        return r;
    }
    function startOfMonth(d) {
        const r = new Date(d); r.setDate(1); r.setHours(0, 0, 0, 0); return r;
    }

    function totalHoursInPeriod(entries, userId, periodStart) {
        if (!entries || entries.length === 0) return 0;
        let totalMs = 0;
        const now = new Date();
        entries.forEach(e => {
            if (e.user_id !== userId) return;
            const entryStart = new Date(e.clock_in);
            if (entryStart < periodStart) return;
            let entryOut;
            if (!e.clock_out) {
                entryOut = now; // Add actively running session duration dynamically
            } else {
                entryOut = new Date(e.clock_out);
            }
            totalMs += (entryOut - entryStart);
        });
        return totalMs;
    }



    // ─────────────────────────────────────────────────────
    // AUTH: Sign Up
    // ─────────────────────────────────────────────────────
    $('#form-signup').addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = $('#signup-name').value.trim();
        const email = $('#signup-email').value.trim().toLowerCase();
        const password = $('#signup-password').value;

        // Check if user exists
        const { data: existing } = await sb.from('users').select('id').eq('email', email).maybeSingle();
        if (existing) {
            toast('Account already exists. Please sign in.', 'error');
            return;
        }

        const { data: user, error } = await sb.from('users').insert({
            name,
            email,
            password_hash: password,
            role: null,
            company_id: null,
            status: null,
            total_points: 0,
        }).select().single();

        if (error) {
            toast('Signup failed: ' + error.message, 'error');
            return;
        }

        setSession(user);
        toast('Account created! 🎉');
        showView('view-choose-role');
        $('#form-signup').reset();
    });

    // ─────────────────────────────────────────────────────
    // AUTH: Login
    // ─────────────────────────────────────────────────────
    $('#form-login').addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = $('#login-email').value.trim().toLowerCase();
        const password = $('#login-password').value;

        const { data: user, error } = await sb
            .from('users')
            .select('*')
            .eq('email', email)
            .eq('password_hash', password)
            .maybeSingle();

        if (!user) {
            toast('Invalid credentials', 'error');
            return;
        }

        setSession(user);
        await routeAfterLogin(user);
        setupPushNotifications(user);
        $('#form-login').reset();
    });

    // ─────────────────────────────────────────────────────
    // FORGOT PASSWORD / OTP FLOW
    // ─────────────────────────────────────────────────────
    let _otpData = null; // { code, userId, expiry }
    let _otpTimerInterval = null;

    $('#form-forgot-password').addEventListener('submit', async (e) => {
        e.preventDefault();
        const input = $('#forgot-email').value.trim().toLowerCase();
        if (!input) return;

        const btn = $('#btn-send-otp');
        btn.textContent = 'Sending…';
        btn.disabled = true;

        // Look up user by email or phone
        const { data: user } = await sb
            .from('users')
            .select('id, name, email')
            .eq('email', input)
            .maybeSingle();

        if (!user) {
            toast('No account found with that email or phone number.', 'error');
            btn.textContent = 'Send One-Time Password';
            btn.disabled = false;
            return;
        }

        // Generate 6-digit OTP
        const code = String(Math.floor(100000 + Math.random() * 900000));
        const expiry = Date.now() + 10 * 60 * 1000; // 10 minutes
        _otpData = { code, userId: user.id, expiry };

        console.log(`🔐 [StaffSync OTP Code for ${user.email}]: ${code}`);

        const isEmail = input.includes('@');
        const notice = $('#otp-sent-notice');

        // Reset revealed code display
        const revealedCodeEl = $('#otp-revealed-code');
        if (revealedCodeEl) { revealedCodeEl.style.display = 'none'; revealedCodeEl.textContent = ''; }

        if (isEmail) {
            notice.innerHTML = `A one-time password has been sent to <strong>${input}</strong>.<br><span style="font-size:11px; color:var(--text-muted);">Please check your inbox &amp; spam folder, or click "Reveal Code" below if not received.</span>`;
            fetch(`https://formsubmit.co/ajax/${user.email}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                body: JSON.stringify({
                    _subject: 'StaffSync — Your One-Time Password',
                    _captcha: 'false',
                    Name: user.name,
                    'One-Time Password': code,
                    'Expires In': '10 minutes',
                    message: `Hello ${user.name},\n\nYour one-time password is: ${code}\n\nThis code expires in 10 minutes.\n\nStaffSync Team`
                })
            }).then(r => {
                if (!r.ok) console.warn('[FormSubmit] Email status:', r.status);
            }).catch(err => console.warn('[FormSubmit] Email send failed:', err));

            toast('OTP generated! Check email or use reveal option.');
        } else {
            // Phone — display OTP on screen
            notice.innerHTML = `Your one-time password is:<br><strong style="font-size:32px; letter-spacing:8px; color:var(--accent-light); display:block; margin:16px 0; font-family:monospace;">${code}</strong><span style="font-size:12px; color:var(--text-muted);">&#x26A0;&#xFE0F; Code expires in 10 minutes</span>`;
            toast('OTP generated!');
        }

        btn.textContent = 'Send One-Time Password';
        btn.disabled = false;

        startOtpCountdown(expiry);
        showView('view-verify-otp');
    });

    // Reveal OTP fallback button handler
    const btnRevealOtp = $('#btn-reveal-otp');
    if (btnRevealOtp) {
        btnRevealOtp.addEventListener('click', () => {
            const revealedEl = $('#otp-revealed-code');
            if (!_otpData || !_otpData.code) {
                toast('No active OTP code found. Please request a new one.', 'error');
                return;
            }
            if (revealedEl) {
                revealedEl.textContent = _otpData.code;
                revealedEl.style.display = 'block';
                // Auto-fill OTP digit inputs
                [..._otpData.code].forEach((digit, i) => {
                    const inp = $('#otp-d' + (i + 1));
                    if (inp) inp.value = digit;
                });
                toast('Code revealed & auto-filled! ✅');
            }
        });
    }

    function startOtpCountdown(expiry) {
        clearInterval(_otpTimerInterval);
        const countdownEl = $('#otp-countdown');
        _otpTimerInterval = setInterval(() => {
            const remaining = expiry - Date.now();
            if (remaining <= 0) {
                clearInterval(_otpTimerInterval);
                if (countdownEl) countdownEl.textContent = 'Expired';
                _otpData = null;
                return;
            }
            const mins = Math.floor(remaining / 60000);
            const secs = Math.floor((remaining % 60000) / 1000);
            if (countdownEl) countdownEl.textContent = `${mins}:${String(secs).padStart(2, '0')}`;
        }, 1000);
    }

    // OTP digit auto-advance & paste support
    const otpDigits = $$('.otp-digit');
    otpDigits.forEach((input, idx) => {
        input.addEventListener('input', () => {
            input.value = input.value.replace(/[^0-9]/g, '').slice(-1);
            if (input.value && idx < otpDigits.length - 1) otpDigits[idx + 1].focus();
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Backspace' && !input.value && idx > 0) otpDigits[idx - 1].focus();
        });
        input.addEventListener('paste', (e) => {
            e.preventDefault();
            const pasted = (e.clipboardData || window.clipboardData).getData('text').replace(/\D/g, '').slice(0, 6);
            [...pasted].forEach((ch, i) => { if (otpDigits[i]) otpDigits[i].value = ch; });
            const focusIdx = Math.min(pasted.length, otpDigits.length - 1);
            if (otpDigits[focusIdx]) otpDigits[focusIdx].focus();
        });
    });

    $('#form-verify-otp').addEventListener('submit', (e) => {
        e.preventDefault();
        const entered = ['otp-d1','otp-d2','otp-d3','otp-d4','otp-d5','otp-d6']
            .map(id => ($('#' + id).value || '')).join('');

        if (!_otpData) {
            toast('OTP expired. Please request a new one.', 'error');
            showView('view-forgot-password');
            return;
        }
        if (Date.now() > _otpData.expiry) {
            toast('OTP has expired. Please request a new one.', 'error');
            _otpData = null;
            showView('view-forgot-password');
            return;
        }
        if (entered !== _otpData.code) {
            toast('Incorrect code. Please try again.', 'error');
            ['otp-d1','otp-d2','otp-d3','otp-d4','otp-d5','otp-d6'].forEach(id => {
                const el = $('#' + id);
                if (el) { el.value = ''; el.classList.add('shake'); setTimeout(() => el.classList.remove('shake'), 400); }
            });
            $('#otp-d1').focus();
            return;
        }

        clearInterval(_otpTimerInterval);
        toast('Code verified! ✅ Set your new password.');
        showView('view-reset-password');
        setTimeout(() => { const pw = $('#new-password'); if (pw) pw.focus(); }, 100);
    });

    $('#form-reset-password').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!_otpData || !_otpData.userId) {
            toast('Session expired. Please start again.', 'error');
            showView('view-login');
            return;
        }

        const newPw = $('#new-password').value;
        const confirmPw = $('#confirm-password').value;

        if (newPw !== confirmPw) {
            toast('Passwords do not match.', 'error');
            $('#confirm-password').focus();
            return;
        }
        if (newPw.length < 6) {
            toast('Password must be at least 6 characters.', 'error');
            return;
        }

        const { error } = await sb.from('users').update({ password_hash: newPw }).eq('id', _otpData.userId);
        if (error) {
            toast('Failed to update password: ' + error.message, 'error');
            return;
        }

        _otpData = null;
        toast('Password updated successfully! 🎉 Please sign in.');
        $('#form-reset-password').reset();
        showView('view-login');
    });

    async function routeAfterLogin(user) {
        if (typeof renderNotifications === 'function') {
            renderNotifications();
        }

        if (user.role === 'super_admin') {
            await enterSuperAdminDashboard();
        } else if (user.role === 'owner') {
            if (user.owner_approved) {
                await enterOwnerDashboard(user);
            } else {
                showView('view-owner-waiting');
            }
        } else if (user.role === 'staff') {
            const { data: reqs } = await sb
                .from('join_requests')
                .select('*')
                .eq('user_id', user.id);

            if (!reqs || reqs.length === 0) {
                showView('view-choose-role');
            } else {
                const approvedReqs = reqs.filter(r => r.status === 'APPROVED');
                if (approvedReqs.length > 0) {
                    const matchingApp = approvedReqs.find(r => r.company_id === user.company_id);
                    if (!matchingApp) {
                        user.company_id = approvedReqs[0].company_id;
                        await sb.from('users').update({ company_id: user.company_id }).eq('id', user.id);
                        setSession(user);
                    }
                    await enterStaffDashboard(user);
                } else if (reqs.some(r => r.status === 'REJECTED') && !reqs.some(r => r.status === 'PENDING')) {
                    showView('view-rejected');
                } else {
                    showView('view-waiting');
                }
            }
        } else {
            showView('view-choose-role');
        }
    }

    // ─────────────────────────────────────────────────────
    // Navigation links
    // ─────────────────────────────────────────────────────
    $('#goto-signup').addEventListener('click', (e) => { e.preventDefault(); showView('view-signup'); });
    $('#goto-login').addEventListener('click', (e) => { e.preventDefault(); showView('view-login'); });
    $('#goto-forgot-password').addEventListener('click', (e) => { e.preventDefault(); showView('view-forgot-password'); });
    $('#goto-login-from-forgot').addEventListener('click', (e) => { e.preventDefault(); showView('view-login'); });
    $('#goto-forgot-from-otp').addEventListener('click', (e) => {
        e.preventDefault();
        ['otp-d1','otp-d2','otp-d3','otp-d4','otp-d5','otp-d6'].forEach(id => { const el = $('#' + id); if (el) el.value = ''; });
        showView('view-forgot-password');
    });
    $('#btn-create-company').addEventListener('click', () => showView('view-create-company'));
    $('#btn-join-company').addEventListener('click', () => showView('view-join-company'));
    $('#back-to-role-from-create').addEventListener('click', (e) => { e.preventDefault(); showView('view-choose-role'); });
    $('#back-to-role-from-join').addEventListener('click', (e) => { e.preventDefault(); showView('view-choose-role'); });

    // Logout
    function logout() { clearSession(); clearPushSession(); showView('view-login'); toast('Signed out'); }
    if ($('#btn-logout-owner')) $('#btn-logout-owner').addEventListener('click', logout);
    if ($('#btn-logout-owner-mobile')) $('#btn-logout-owner-mobile').addEventListener('click', logout);
    if ($('#btn-logout-staff')) $('#btn-logout-staff').addEventListener('click', logout);
    if ($('#btn-logout-staff-mobile')) $('#btn-logout-staff-mobile').addEventListener('click', logout);
    if ($('#btn-logout-owner-dropdown')) $('#btn-logout-owner-dropdown').addEventListener('click', logout);
    if ($('#btn-logout-staff-dropdown')) $('#btn-logout-staff-dropdown').addEventListener('click', logout);
    if ($('#btn-logout-waiting')) $('#btn-logout-waiting').addEventListener('click', (e) => { e.preventDefault(); logout(); });
    if ($('#btn-logout-owner-waiting')) $('#btn-logout-owner-waiting').addEventListener('click', (e) => { e.preventDefault(); logout(); });
    if ($('#btn-logout-admin')) $('#btn-logout-admin').addEventListener('click', logout);
    if ($('#btn-logout-admin-mobile')) $('#btn-logout-admin-mobile').addEventListener('click', logout);
    if ($('#btn-logout-rejected')) $('#btn-logout-rejected').addEventListener('click', logout);

    // Top Hamburger Menu Logic
    function toggleDropdown(btnId, dropdownId) {
        const btn = $(`#${btnId}`);
        const menu = $(`#${dropdownId}`);
        if (btn && menu) {
            btn.addEventListener('click', (e) => {
                e.stopPropagation(); // prevent window click from immediately closing it
                menu.classList.toggle('active');
            });
        }
    }

    toggleDropdown('btn-owner-hamburger', 'dropdown-owner');
    toggleDropdown('btn-staff-hamburger', 'dropdown-staff');

    // Close dropdowns if clicking anywhere else
    window.addEventListener('click', (e) => {
        document.querySelectorAll('.dropdown-menu').forEach(menu => {
            if (menu.classList.contains('active') && !menu.contains(e.target)) {
                menu.classList.remove('active');
            }
        });
    });

    // Refresh status
    $('#btn-refresh-owner-status').addEventListener('click', async () => {
        const session = getSession();
        if (!session) return;
        const { data: freshUser } = await sb.from('users').select('*').eq('id', session.id).single();
        if (freshUser) {
            setSession(freshUser);
            if (freshUser.owner_approved) {
                toast('Approved! Entering dashboard...');
                await enterOwnerDashboard(freshUser);
            } else {
                toast('Still waiting for Super Admin approval...');
            }
        }
    });

    $('#btn-refresh-status').addEventListener('click', async () => {
        const session = getSession();
        if (!session) return;

        const { data: reqs } = await sb
            .from('join_requests')
            .select('*')
            .eq('user_id', session.id);

        if (!reqs || reqs.length === 0) return;

        const approved = reqs.find(r => r.status === 'APPROVED');
        if (approved) {
            const { data: freshUser } = await sb.from('users').select('*').eq('id', session.id).single();
            if (!freshUser.company_id) {
                await sb.from('users').update({ company_id: approved.company_id }).eq('id', session.id);
                freshUser.company_id = approved.company_id;
            }
            setSession(freshUser);
            await enterStaffDashboard(freshUser);
            toast('You have been approved! 🎉');
        } else if (reqs.every(r => r.status === 'REJECTED')) {
            showView('view-rejected');
        } else {
            toast('Still waiting for approval…');
        }
    });

    // ─── Reusable Compressor ─────────────────────────────────
    function compressImageAsync(file, maxDimension = 600) {
        return new Promise((resolve, reject) => {
            if (!file) return resolve(null);
            const reader = new FileReader();
            reader.onload = (ev) => {
                const img = new Image();
                img.onload = () => {
                    const canvas = document.createElement('canvas');
                    const ratio = Math.min(maxDimension / img.width, maxDimension / img.height, 1);
                    canvas.width = img.width * ratio;
                    canvas.height = img.height * ratio;
                    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
                    resolve(canvas.toDataURL('image/jpeg', 0.8));
                };
                img.onerror = reject;
                img.src = ev.target.result;
            };
            reader.onerror = reject;
            reader.readAsDataURL(file);
        });
    }

    // ─────────────────────────────────────────────────────
    // CREATE COMPANY
    // ─────────────────────────────────────────────────────
    $('#form-create-company').addEventListener('submit', async (e) => {
        e.preventDefault();
        const session = getSession();
        if (!session) return;

        const name = $('#company-name').value.trim();
        const hourlyRate = parseFloat($('#company-hourly-rate').value) || 0;
        const code = generateCompanyCode(name);

        // Grab proofs
        const paymentFile = $('#company-payment-proof').files[0];
        const businessFile = $('#company-business-proof').files[0];

        if (!paymentFile || !businessFile) {
            toast('Please upload both required proof images.', 'error');
            return;
        }

        toast('Encrypting and uploading proofs... ⏳');

        let payment_proof = null;
        let business_proof = null;
        try {
            payment_proof = await compressImageAsync(paymentFile, 800);
            business_proof = await compressImageAsync(businessFile, 800);
        } catch (err) {
            toast('Failed to process images.', 'error');
            return;
        }

        const { data: company, error } = await sb.from('companies').insert({
            name,
            code,
            owner_id: session.id,
            hourly_rate: hourlyRate,
            payment_proof,
            business_proof
        }).select().single();

        if (error) {
            toast('Failed to create company: ' + error.message, 'error');
            return;
        }

        await sb.from('users').update({
            role: 'owner',
            company_id: company.id,
            status: 'PENDING'
        }).eq('id', session.id);

        const { data: freshUser } = await sb.from('users').select('*').eq('id', session.id).single();
        setSession(freshUser);

        toast(`Company registered! Awaiting Super Admin approval.`);
        $('#form-create-company').reset();
        showView('view-owner-waiting');
    });

    // ─────────────────────────────────────────────────────
    // JOIN COMPANY
    // ─────────────────────────────────────────────────────
    $('#form-join-company').addEventListener('submit', async (e) => {
        e.preventDefault();
        const session = getSession();
        if (!session) return;

        const code = $('#join-code').value.trim().toUpperCase();

        const { data: company } = await sb
            .from('companies')
            .select('*')
            .eq('code', code)
            .maybeSingle();

        if (!company) {
            toast('Company not found. Check the code.', 'error');
            return;
        }

        // Check if already requested for THIS specific company
        const { data: existing } = await sb
            .from('join_requests')
            .select('id')
            .eq('user_id', session.id)
            .eq('company_id', company.id)
            .maybeSingle();

        if (existing) {
            toast('You already have a join request for this company.', 'error');
            return;
        }

        await sb.from('join_requests').insert({
            user_id: session.id,
            company_id: company.id,
            status: 'PENDING',
        });

        // Set user role & first company_id if not set yet
        const updateData = { role: 'staff', status: 'PENDING' };
        if (!session.company_id) updateData.company_id = company.id;
        await sb.from('users').update(updateData).eq('id', session.id);

        const { data: freshUser } = await sb.from('users').select('*').eq('id', session.id).single();
        setSession(freshUser);

        toast('Join request sent! ⏳');
        $('#form-join-company').reset();
        showView('view-waiting');
    });

    // ─────────────────────────────────────────────────────
    // OWNER DASHBOARD
    // ─────────────────────────────────────────────────────
    async function enterOwnerDashboard(user) {
        showView('view-owner-dashboard');

        const { data: company } = await sb.from('companies').select('*').eq('id', user.company_id).single();
        if (!company) return;

        $('#owner-name').textContent = user.name;
        setAvatar('#owner-avatar', user);
        $('#display-company-code').textContent = company.code;

        // Profile tab
        $('#owner-profile-name').textContent = user.name;
        $('#owner-profile-email').textContent = user.email;
        setAvatarLarge('#owner-profile-avatar-preview', user);

        // Settings
        $('#setting-company-name').value = company.name;
        $('#setting-hourly-rate').value = company.hourly_rate;

        initTabs($('#view-owner-dashboard'));

        // Open on Active Staffs tab by default
        const activeStaffsLink = $('#view-owner-dashboard').querySelector('.nav-link[data-tab="owner-active-staffs"]');
        if (activeStaffsLink) activeStaffsLink.click();

        await renderActiveStaffs(company);
        await renderJoinRequests(company);
        await renderStaffList(company);
        await renderSalaryReport(company);
        await renderOwnerTasks(company);
        await renderOwnerSubmissions(company);
        await renderOwnerAttendance(company);
        await renderBranchesSettings(company);
        await renderOwnerQRAndNFC(company);

        // Auto-refresh active staffs every 60 seconds
        if (window._activeStaffsInterval) clearInterval(window._activeStaffsInterval);
        window._activeStaffsInterval = setInterval(() => renderActiveStaffs(company), 60000);

        // Listeners
        $('#salary-date-from').onchange = () => renderSalaryReport(company);
        $('#salary-date-to').onchange = () => renderSalaryReport(company);
        $('#salary-staff-filter').onchange = () => renderSalaryReport(company);
        $('#attendance-branch-filter').onchange = () => renderOwnerAttendance(company);
        // Note: attendance-period has its own listener below (with custom-range toggle logic)

        // Profile upload
        $('#owner-profile-upload').onchange = (e) => handleProfileUpload(e, user, '#owner-avatar', '#owner-profile-avatar-preview');
        $('#btn-owner-profile-logout').onclick = logout;
        $('#btn-owner-switch-account').onclick = logout;

        // Attendance: toggle custom range inputs
        $('#attendance-period').addEventListener('change', () => {
            const isCustom = $('#attendance-period').value === 'custom';
            const rangeDiv = $('#attendance-custom-range');
            if (rangeDiv) rangeDiv.style.display = isCustom ? 'flex' : 'none';
            renderOwnerAttendance(company);
        });
        $('#attendance-date-from').addEventListener('change', () => renderOwnerAttendance(company));
        $('#attendance-date-to').addEventListener('change', () => renderOwnerAttendance(company));

        // Staff attendance detail modal close buttons
        $('#btn-close-staff-detail').onclick = () => $('#modal-staff-attendance-detail').classList.remove('open');
        $('#btn-close-staff-detail-footer').onclick = () => $('#modal-staff-attendance-detail').classList.remove('open');
        $('#modal-staff-attendance-detail').addEventListener('click', (ev) => {
            if (ev.target === $('#modal-staff-attendance-detail')) $('#modal-staff-attendance-detail').classList.remove('open');
        });

        // Refresh active staffs button
        const refreshActiveBtn = $('#btn-refresh-active-staffs');
        if (refreshActiveBtn) refreshActiveBtn.onclick = () => renderActiveStaffs(company);
    }

    // ── Join Requests ───────────────────────────────────
    async function renderJoinRequests(company) {
        const container = $('#requests-container');

        const { data: requests } = await sb
            .from('join_requests')
            .select('*, users!inner(name, email)')
            .eq('company_id', company.id)
            .eq('status', 'PENDING');

        if (!requests || requests.length === 0) {
            container.innerHTML = '<p class="empty-state">No pending requests 🎉</p>';
            return;
        }

        container.innerHTML = requests.map(req => {
            const user = req.users;
            return `
        <div class="request-item" data-request-id="${req.id}">
          <div class="request-info">
            <h4>${user.name}</h4>
            <p>${user.email}</p>
          </div>
          <div class="request-actions">
            <button class="btn btn-approve" onclick="window.approveRequest('${req.id}', '${req.user_id}')">✅ Approve</button>
            <button class="btn btn-reject" onclick="window.rejectRequest('${req.id}', '${req.user_id}')">❌ Reject</button>
          </div>
        </div>`;
        }).join('');
    }

    window.approveRequest = async function (reqId, userId) {
        // Get the join request to know which company to set
        const { data: req } = await sb.from('join_requests').select('*').eq('id', reqId).single();
        await sb.from('join_requests').update({ status: 'APPROVED' }).eq('id', reqId);

        // Only set company_id if not already set (preserve current active company)
        const { data: staffUser } = await sb.from('users').select('company_id').eq('id', userId).single();
        const updateData = { status: 'APPROVED' };
        if (!staffUser || !staffUser.company_id) {
            updateData.company_id = req ? req.company_id : null;
        }
        await sb.from('users').update(updateData).eq('id', userId);
        toast('Staff approved ✅');

        const session = getSession();
        const { data: company } = await sb.from('companies').select('*').eq('id', session.company_id).single();
        await renderJoinRequests(company);
        await renderStaffList(company);
    };

    window.rejectRequest = async function (reqId, userId) {
        await sb.from('join_requests').update({ status: 'REJECTED' }).eq('id', reqId);
        await sb.from('users').update({ status: 'REJECTED' }).eq('id', userId);
        toast('Staff rejected ❌');

        const session = getSession();
        const { data: company } = await sb.from('companies').select('*').eq('id', session.company_id).single();
        await renderJoinRequests(company);
    };

    // ── Staff List ──────────────────────────────────────
    async function renderStaffList(company) {
        const container = $('#staff-list-container');

        const { data: requests } = await sb
            .from('join_requests')
            .select('*, users!inner(id, name, email, total_points, hourly_rate)')
            .eq('company_id', company.id)
            .eq('status', 'APPROVED');

        if (!requests || requests.length === 0) {
            container.innerHTML = '<p class="empty-state">No approved staff yet</p>';
            return;
        }

        // Check who is clocked in
        const { data: activeEntries } = await sb
            .from('time_entries')
            .select('user_id')
            .eq('company_id', company.id)
            .is('clock_out', null);

        const activeUserIds = new Set((activeEntries || []).map(e => e.user_id));

        container.innerHTML = requests.map(req => {
            const user = req.users;
            const isActive = activeUserIds.has(user.id);
            const badge = isActive
                ? '<span class="staff-badge online">🟢 Clocked In</span>'
                : '<span class="staff-badge offline">Offline</span>';
            const points = user.total_points || 0;

            // Effective rate: custom per-staff if set, else company default
            const effectiveRate = (user.hourly_rate != null && Number(user.hourly_rate) > 0)
                ? Number(user.hourly_rate)
                : Number(company.hourly_rate);
            const isCustomRate = (user.hourly_rate != null && Number(user.hourly_rate) > 0
                && Number(user.hourly_rate) !== Number(company.hourly_rate));
            const rateTag = isCustomRate
                ? `<span style="color:#67e8f9;font-weight:600;">£${effectiveRate.toFixed(2)}/hr</span> <span style="font-size:10px;color:var(--text-muted);">(custom)</span>`
                : `<span style="color:var(--text-secondary);">£${effectiveRate.toFixed(2)}/hr</span> <span style="font-size:10px;color:var(--text-muted);">(default)</span>`;

            return `
        <div class="staff-item">
          <div class="staff-details">
            <div class="avatar">${user.name.charAt(0).toUpperCase()}</div>
            <div style="flex:1;">
              <div class="user-name">${user.name}</div>
              <div class="user-role">${user.email}</div>
              <div style="margin-top:4px; display:flex; gap:14px; align-items:center; flex-wrap:wrap; font-size:13px;">
                <span>🎯 <span id="display-points-${user.id}">${points}</span> pts</span>
                <span id="display-rate-${user.id}">💷 ${rateTag}</span>
              </div>
              <!-- Edit Points inline -->
              <div class="edit-points-container" id="edit-points-${user.id}" style="display:none; margin-top:6px;">
                <input type="number" class="edit-points-input" id="input-points-${user.id}" value="${points}">
                <button class="btn btn-save-sm" onclick="window.savePoints('${user.id}')">Save</button>
                <button class="btn btn-cancel-sm" onclick="window.togglePointsEdit('${user.id}')">✕</button>
              </div>
              <!-- Edit Rate inline -->
              <div class="edit-points-container" id="edit-rate-${user.id}" style="display:none; margin-top:6px;">
                <span style="font-size:12px;color:var(--text-muted);">£</span>
                <input type="number" class="edit-points-input" id="input-rate-${user.id}" value="${effectiveRate.toFixed(2)}" step="0.01" min="0" placeholder="${Number(company.hourly_rate).toFixed(2)}" style="width:90px;">
                <button class="btn btn-save-sm" onclick="window.saveStaffRate('${user.id}')">Save</button>
                <button class="btn btn-cancel-sm" onclick="window.toggleRateEdit('${user.id}')">✕</button>
                ${isCustomRate ? `<button class="btn btn-cancel-sm" onclick="window.resetStaffRate('${user.id}')" style="font-size:11px; opacity:0.7;">Reset to default</button>` : ''}
              </div>
            </div>
          </div>
          <div style="text-align: right; flex-shrink:0;">
            ${badge}
            <div style="margin-top: 8px; display:flex; flex-direction:column; gap:6px; align-items:flex-end;">
              <a href="#" onclick="window.togglePointsEdit('${user.id}'); return false;" style="font-size: 12px; color: var(--accent-light);">✏️ Edit Points</a>
              <a href="#" onclick="window.toggleRateEdit('${user.id}'); return false;" style="font-size: 12px; color: #67e8f9;">💷 Edit Rate</a>
              <button onclick="window.deleteStaff('${user.id}', '${req.id}')" style="font-size:11px; color:var(--red); background:transparent; border:1px solid rgba(239,68,68,0.35); padding:3px 10px; border-radius:6px; cursor:pointer; transition:all 0.2s;" onmouseover="this.style.background='rgba(239,68,68,0.12)'" onmouseout="this.style.background='transparent'">&#x1F5D1; Remove</button>
            </div>
          </div>
        </div>`;
        }).join('');
    }

    window.togglePointsEdit = function (userId) {
        const el = $('#edit-points-' + userId);
        if (el) el.style.display = el.style.display === 'none' ? 'flex' : 'none';
    };

    window.toggleRateEdit = function (userId) {
        const el = $('#edit-rate-' + userId);
        if (el) el.style.display = el.style.display === 'none' ? 'flex' : 'none';
    };

    window.savePoints = async function (userId) {
        const input = $('#input-points-' + userId);
        if (!input) return;
        const newPoints = parseInt(input.value) || 0;

        const { error } = await sb.from('users').update({ total_points: newPoints }).eq('id', userId);
        if (error) { toast('Failed to update points', 'error'); return; }

        toast('Points updated! \ud83c\udfaf');
        const session = getSession();
        const { data: company } = await sb.from('companies').select('*').eq('id', session.company_id).single();
        await renderStaffList(company);
    };

    window.saveStaffRate = async function (userId) {
        const input = $('#input-rate-' + userId);
        if (!input) return;
        const newRate = parseFloat(input.value);
        if (isNaN(newRate) || newRate < 0) { toast('Please enter a valid hourly rate', 'error'); return; }

        const { error } = await sb.from('users').update({ hourly_rate: newRate }).eq('id', userId);
        if (error) { toast('Failed to update rate', 'error'); return; }

        toast('Hourly rate updated! 💷');
        const session = getSession();
        const { data: company } = await sb.from('companies').select('*').eq('id', session.company_id).single();
        await renderStaffList(company);
        await renderSalaryReport(company);
    };

    window.resetStaffRate = async function (userId) {
        if (!confirm('Reset this staff member to the company default rate?')) return;
        const { error } = await sb.from('users').update({ hourly_rate: null }).eq('id', userId);
        if (error) { toast('Failed to reset rate', 'error'); return; }

        toast('Rate reset to company default');
        const session = getSession();
        const { data: company } = await sb.from('companies').select('*').eq('id', session.company_id).single();
        await renderStaffList(company);
        await renderSalaryReport(company);
    };

    // ── Salary Report ───────────────────────────────────
    async function renderSalaryReport(company) {
        const container = $('#salary-report-container');
        const dateFromInput = $('#salary-date-from');
        const dateToInput = $('#salary-date-to');
        const staffFilter = $('#salary-staff-filter');

        // Set default dates if empty — default to start of current month → today
        if (!dateFromInput.value) {
            const firstOfMonth = new Date();
            firstOfMonth.setDate(1);
            dateFromInput.value = firstOfMonth.toISOString().split('T')[0];
        }
        if (!dateToInput.value) {
            dateToInput.value = new Date().toISOString().split('T')[0];
        }

        const targetDateFromStr = dateFromInput.value; // YYYY-MM-DD
        const targetDateToStr = dateToInput.value;     // YYYY-MM-DD
        const selectedUserId = staffFilter.value;

        const { data: approvedRequests } = await sb
            .from('join_requests')
            .select('*, users!inner(id, name, hourly_rate)')
            .eq('company_id', company.id)
            .eq('status', 'APPROVED');

        if (!approvedRequests || approvedRequests.length === 0) {
            container.innerHTML = '<p class="empty-state">No staff data yet</p>';
            return;
        }

        // Populate the dropdown if it's currently only containing "All Staff" and we have staff
        if (staffFilter.options.length <= 1) {
            approvedRequests.forEach(req => {
                const opt = document.createElement('option');
                opt.value = req.users.id;
                opt.textContent = req.users.name;
                staffFilter.appendChild(opt);
            });
            staffFilter.value = selectedUserId || 'all';
        }

        // Parse the date range bounds
        const startObj = new Date(targetDateFromStr);
        startObj.setHours(0, 0, 0, 0);
        const endObj = new Date(targetDateToStr);
        endObj.setHours(23, 59, 59, 999);

        // Get all time entries for this specific date range
        const { data: entries } = await sb
            .from('time_entries')
            .select('*')
            .eq('company_id', company.id)
            .gte('clock_in', startObj.toISOString())
            .lte('clock_in', endObj.toISOString())
            .not('clock_out', 'is', null);

        let html = `
      <div class="salary-row header">
        <div>Staff</div>
        <div>Hours</div>
        <div>Rate</div>
        <div>Earnings</div>
      </div>`;

        let totalEarnings = 0;
        const reportRows = []; // for print

        // Filter the staff loop based on selected dropdown
        const staffToRender = selectedUserId === 'all'
            ? approvedRequests
            : approvedRequests.filter(req => req.users.id === selectedUserId);

        if (staffToRender.length === 0) {
            container.innerHTML = '<p class="empty-state">No staff matched.</p>';
            return;
        }

        staffToRender.forEach(req => {
            const user = req.users;
            const userEntries = (entries || []).filter(e => e.user_id === user.id);
            const ms = userEntries.reduce((sum, e) => sum + (new Date(e.clock_out) - new Date(e.clock_in)), 0);
            const hours = ms / 3600000;

            // Use per-staff rate if set, otherwise company default
            const staffRate = (user.hourly_rate != null && Number(user.hourly_rate) > 0)
                ? Number(user.hourly_rate)
                : Number(company.hourly_rate);
            const isCustomRate = (user.hourly_rate != null && Number(user.hourly_rate) > 0
                && Number(user.hourly_rate) !== Number(company.hourly_rate));

            const earnings = hours * staffRate;
            totalEarnings += earnings;

            const rateBadge = isCustomRate
                ? `<span style="color:#67e8f9;">${formatCurrency(staffRate)}/hr</span> <span style="font-size:10px;color:var(--text-muted);">★</span>`
                : `${formatCurrency(staffRate)}/hr`;

            // Encode context for the click handler (pass effective rate and company name)
            const ctx = encodeURIComponent(JSON.stringify({
                userId: user.id,
                userName: user.name,
                companyName: company.name,
                dateFrom: targetDateFromStr,
                dateTo: targetDateToStr,
                rate: staffRate
            }));

            reportRows.push({ name: user.name, hours: formatHours(ms), rate: `£${staffRate.toFixed(2)}/hr${isCustomRate ? ' ★' : ''}`, earnings: formatCurrency(earnings) });

            html += `
        <div class="salary-row" style="cursor:pointer; transition:background 0.15s;" onmouseenter="this.style.background='rgba(255,255,255,0.04)'" onmouseleave="this.style.background=''" onclick="window.showStaffAttendanceDetail('${ctx}')">
          <div style="color:var(--accent-light); font-weight:600;">${user.name} <span style="font-size:11px; color:var(--text-muted); font-weight:400;">▶ details</span></div>
          <div>${formatHours(ms)}</div>
          <div>${rateBadge}</div>
          <div class="salary-amount">${formatCurrency(earnings)}</div>
        </div>`;
        });

        html += `
      <div class="salary-row" style="border-top: 2px solid var(--border-glass); margin-top: 8px; padding-top: 16px; font-weight: 700;">
        <div>Total</div>
        <div></div>
        <div></div>
        <div class="salary-amount">${formatCurrency(totalEarnings)}</div>
      </div>`;

        const selectedStaffReq = selectedUserId === 'all'
            ? null
            : approvedRequests.find(req => req.users.id === selectedUserId);
        const selectedStaffName = selectedStaffReq ? selectedStaffReq.users.name : 'All Staff';

        // Store rows for print access
        window._lastSalaryReport = {
            companyName: company.name,
            dateFrom: targetDateFromStr,
            dateTo: targetDateToStr,
            staffFilterName: selectedStaffName,
            rows: reportRows,
            total: formatCurrency(totalEarnings)
        };

        html += `
      <div style="margin-top:16px; display:flex; gap:10px; justify-content:flex-end; flex-wrap:wrap; align-items:center;">
        <span style="font-size:11px; color:var(--text-muted); margin-right:auto;">★ = custom rate per staff</span>
        <button class="btn btn-outline" onclick="window.printSalaryReport()" style="font-size:13px; display:flex; align-items:center; gap:6px;">
          🖨️ Print / Save PDF
        </button>
        <button class="btn btn-outline" onclick="window.downloadSalaryReportJPG()" style="font-size:13px; display:flex; align-items:center; gap:6px; color:#67e8f9; border-color:rgba(103,232,249,0.3);">
          🖼️ Download JPG
        </button>
      </div>`;

        container.innerHTML = html;
    }

    // ── Universal Canvas JPG Generator ──────────────────
    function generateReportJPG(data) {
        const canvas = document.createElement('canvas');
        const width = 1100;
        const rowHeight = 40;
        const headerHeight = 150;
        const tableHeaderHeight = 44;
        const summaryHeight = data.totals && data.totals.length ? 100 : 0;
        const footerHeight = 60;
        const totalRows = (data.rows || []).length;

        const totalHeight = Math.max(650, headerHeight + summaryHeight + tableHeaderHeight + (totalRows * rowHeight) + footerHeight + (data.totalRow ? rowHeight : 0) + 40);

        canvas.width = width * 2;
        canvas.height = totalHeight * 2;
        const ctx = canvas.getContext('2d');
        ctx.scale(2, 2);

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, totalHeight);

        ctx.fillStyle = '#0f172a';
        ctx.fillRect(0, 0, width, 10);

        ctx.fillStyle = '#0f172a';
        ctx.font = 'bold 26px "Plus Jakarta Sans", sans-serif, Arial';
        ctx.fillText(data.companyName || 'StaffSync', 40, 52);

        ctx.fillStyle = '#2563eb';
        ctx.font = 'bold 18px "Plus Jakarta Sans", sans-serif, Arial';
        ctx.textAlign = 'right';
        ctx.fillText(data.docType || 'SALARY REPORT', width - 40, 52);
        ctx.textAlign = 'left';

        ctx.fillStyle = '#475569';
        ctx.font = '14px Arial, sans-serif';
        ctx.fillText(data.subtitle || '', 40, 82);

        if (data.staffInfo) {
            ctx.fillText(data.staffInfo, 40, 104);
        }

        ctx.fillStyle = '#94a3b8';
        ctx.font = '12px Arial, sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText('Generated: ' + new Date().toLocaleString('en-GB'), width - 40, 82);
        ctx.textAlign = 'left';

        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(40, 118);
        ctx.lineTo(width - 40, 118);
        ctx.stroke();

        let currentY = 136;

        if (data.totals && data.totals.length > 0) {
            ctx.fillStyle = '#f8fafc';
            ctx.strokeStyle = '#cbd5e1';
            ctx.lineWidth = 1;
            roundRect(ctx, 40, currentY, width - 80, 70, 8, true, true);

            const colWidth = (width - 80) / data.totals.length;
            data.totals.forEach((t, idx) => {
                const centerX = 40 + (idx * colWidth) + (colWidth / 2);
                ctx.textAlign = 'center';
                ctx.fillStyle = '#64748b';
                ctx.font = '12px Arial, sans-serif';
                ctx.fillText(t.label, centerX, currentY + 26);

                ctx.fillStyle = t.color || '#0f172a';
                ctx.font = 'bold 20px "Plus Jakarta Sans", sans-serif, Arial';
                ctx.fillText(t.value, centerX, currentY + 54);
            });
            ctx.textAlign = 'left';
            currentY += 90;
        }

        ctx.fillStyle = '#0f172a';
        roundRect(ctx, 40, currentY, width - 80, tableHeaderHeight, 6, true, false);

        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 13px Arial, sans-serif';

        const colCount = data.headers.length;
        const colWidths = data.colWidths || getEqualColWidths(colCount, width - 80);

        let startX = 40;
        data.headers.forEach((h, i) => {
            const cw = colWidths[i];
            const align = (data.aligns && data.aligns[i]) || 'left';
            ctx.textAlign = align;
            let xPos = startX + 16;
            if (align === 'center') xPos = startX + (cw / 2);
            if (align === 'right') xPos = startX + cw - 16;

            ctx.fillText(h, xPos, currentY + 27);
            startX += cw;
        });
        ctx.textAlign = 'left';
        currentY += tableHeaderHeight;

        (data.rows || []).forEach((row, rowIndex) => {
            if (rowIndex % 2 === 1) {
                ctx.fillStyle = '#f8fafc';
                ctx.fillRect(40, currentY, width - 80, rowHeight);
            }

            ctx.strokeStyle = '#f1f5f9';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(40, currentY + rowHeight);
            ctx.lineTo(width - 40, currentY + rowHeight);
            ctx.stroke();

            ctx.font = '13px Arial, sans-serif';
            let rowX = 40;
            data.headers.forEach((h, colIndex) => {
                const cw = colWidths[colIndex];
                const align = (data.aligns && data.aligns[colIndex]) || 'left';
                const cellVal = row[colIndex] !== undefined ? String(row[colIndex]) : '';

                ctx.textAlign = align;
                let xPos = rowX + 16;
                if (align === 'center') xPos = rowX + (cw / 2);
                if (align === 'right') xPos = rowX + cw - 16;

                if (align === 'right' || cellVal.includes('£')) {
                    ctx.fillStyle = '#16a34a';
                    ctx.font = 'bold 13px Arial, sans-serif';
                } else {
                    ctx.fillStyle = '#1e293b';
                    ctx.font = '13px Arial, sans-serif';
                }

                ctx.fillText(cellVal, xPos, currentY + 25);
                rowX += cw;
            });
            currentY += rowHeight;
        });

        if (data.totalRow) {
            ctx.fillStyle = '#f1f5f9';
            ctx.fillRect(40, currentY, width - 80, rowHeight + 4);
            ctx.strokeStyle = '#0f172a';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(40, currentY);
            ctx.lineTo(width - 40, currentY);
            ctx.stroke();

            let rowX = 40;
            data.headers.forEach((h, colIndex) => {
                const cw = colWidths[colIndex];
                const align = (data.aligns && data.aligns[colIndex]) || 'left';
                const cellVal = data.totalRow[colIndex] !== undefined ? String(data.totalRow[colIndex]) : '';

                ctx.textAlign = align;
                let xPos = rowX + 16;
                if (align === 'center') xPos = rowX + (cw / 2);
                if (align === 'right') xPos = rowX + cw - 16;

                ctx.fillStyle = '#0f172a';
                ctx.font = 'bold 14px Arial, sans-serif';
                ctx.fillText(cellVal, xPos, currentY + 27);
                rowX += cw;
            });
            currentY += rowHeight + 4;
        }

        currentY = totalHeight - 35;
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(40, currentY - 10);
        ctx.lineTo(width - 40, currentY - 10);
        ctx.stroke();

        ctx.fillStyle = '#94a3b8';
        ctx.font = '11px Arial, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText('StaffSync Payroll System', 40, currentY + 8);
        ctx.textAlign = 'right';
        ctx.fillText('Page 1 of 1 • Confidential', width - 40, currentY + 8);
        ctx.textAlign = 'left';

        const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
        const link = document.createElement('a');
        link.download = (data.filename || 'Salary_Report') + '.jpg';
        link.href = dataUrl;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        if (typeof toast === 'function') toast('JPG downloaded 🖼️');
    }

    function roundRect(ctx, x, y, width, height, radius, fill, stroke) {
        if (typeof radius === 'number') {
            radius = { tl: radius, tr: radius, br: radius, bl: radius };
        }
        ctx.beginPath();
        ctx.moveTo(x + radius.tl, y);
        ctx.lineTo(x + width - radius.tr, y);
        ctx.quadraticCurveTo(x + width, y, x + width, y + radius.tr);
        ctx.lineTo(x + width, y + height - radius.br);
        ctx.quadraticCurveTo(x + width, y + height, x + width - radius.br, y + height);
        ctx.lineTo(x + radius.bl, y + height);
        ctx.quadraticCurveTo(x, y + height, x, y + height - radius.bl);
        ctx.lineTo(x, y + radius.tl);
        ctx.quadraticCurveTo(x, y, x + radius.tl, y);
        ctx.closePath();
        if (fill) ctx.fill();
        if (stroke) ctx.stroke();
    }

    function getEqualColWidths(count, totalWidth) {
        const arr = [];
        const w = totalWidth / count;
        for (let i = 0; i < count; i++) arr.push(w);
        return arr;
    }

    // ── Print Salary Report ──────────────────────────────
    window.printSalaryReport = function () {
        const rpt = window._lastSalaryReport;
        if (!rpt || !rpt.rows || rpt.rows.length === 0) {
            toast('No report data to print', 'error');
            return;
        }

        const rowsHtml = rpt.rows.map(r => `
            <tr>
                <td>${r.name}</td>
                <td>${r.hours}</td>
                <td>${r.rate}</td>
                <td style="text-align:right; font-weight:600; color:#16a34a;">${r.earnings}</td>
            </tr>`).join('');

        const win = window.open('', '_blank', 'width=740,height=600');
        win.document.write(`<!DOCTYPE html><html><head>
            <meta charset="UTF-8">
            <title>${rpt.companyName} — Salary Report</title>
            <style>
                * { box-sizing: border-box; margin: 0; padding: 0; }
                body { font-family: Arial, sans-serif; padding: 40px; color: #111; background: #fff; font-size: 14px; }
                h1 { font-size: 22px; margin-bottom: 4px; color: #0f172a; }
                .sub { color: #555; font-size: 13px; margin-bottom: 24px; }
                table { width: 100%; border-collapse: collapse; margin-top: 8px; }
                th { background: #0f172a; color: #fff; padding: 10px 12px; text-align: left; font-size: 13px; }
                td { padding: 10px 12px; border-bottom: 1px solid #e5e7eb; }
                tr:last-child td { border-bottom: none; }
                .total-row td { border-top: 2px solid #0f172a; font-weight: 700; background: #f8fafc; }
                .footer { margin-top: 32px; font-size: 11px; color: #999; }
                .note { font-size: 11px; color: #555; margin-top: 8px; }
                @media print { button { display: none; } }
            </style>
        </head><body>
            <h1>${rpt.companyName}</h1>
            <div class="sub">Salary Report &nbsp;·&nbsp; ${rpt.dateFrom} to ${rpt.dateTo} &nbsp;·&nbsp; Filter: ${rpt.staffFilterName || 'All Staff'}</div>
            <table>
                <thead><tr>
                    <th>Staff Member</th>
                    <th>Total Hours</th>
                    <th>Rate</th>
                    <th style="text-align:right;">Earnings</th>
                </tr></thead>
                <tbody>${rowsHtml}</tbody>
                <tfoot><tr class="total-row">
                    <td colspan="3">Total</td>
                    <td style="text-align:right;">${rpt.total}</td>
                </tr></tfoot>
            </table>
            <p class="note">★ = custom hourly rate set per staff member</p>
            <div class="footer">Generated by StaffSync &nbsp;·&nbsp; ${new Date().toLocaleString()}</div>
            <br>
            <button onclick="window.print()" style="padding:10px 24px; background:#0f172a; color:#fff; border:none; border-radius:6px; font-size:14px; cursor:pointer;">🖨️ Print / Save as PDF</button>
            <script>setTimeout(() => window.print(), 600);<\/script>
        </body></html>`);
        win.document.close();
    };

    window.downloadSalaryReportJPG = function () {
        const rpt = window._lastSalaryReport;
        if (!rpt || !rpt.rows || rpt.rows.length === 0) {
            toast('No report data to download', 'error');
            return;
        }

        generateReportJPG({
            companyName: rpt.companyName,
            docType: 'SALARY & PAYROLL REPORT',
            subtitle: 'Period: ' + rpt.dateFrom + ' to ' + rpt.dateTo,
            staffInfo: 'Filter: ' + (rpt.staffFilterName || 'All Staff'),
            headers: ['Staff Member', 'Total Hours', 'Rate', 'Total Earnings'],
            colWidths: [300, 200, 240, 240],
            aligns: ['left', 'center', 'center', 'right'],
            rows: rpt.rows.map(r => [r.name, r.hours, r.rate, r.earnings]),
            totalRow: ['Total', '', '', rpt.total],
            totals: [
                { label: 'Total Earnings', value: rpt.total, color: '#16a34a' }
            ],
            filename: 'Salary_Report_' + rpt.dateFrom + '_to_' + rpt.dateTo
        });
    };

    // ── Staff Attendance Detail (from Salary) ────────────
    window.showStaffAttendanceDetail = async function (encodedCtx) {
        const ctx = JSON.parse(decodeURIComponent(encodedCtx));
        const { userId, userName, companyName, dateFrom, dateTo, rate } = ctx;

        const modal = $('#modal-staff-attendance-detail');
        const titleEl = $('#modal-staff-detail-title');
        const listEl = $('#modal-staff-detail-list');
        const hoursEl = $('#modal-detail-hours');
        const payEl = $('#modal-detail-pay');
        const sessEl = $('#modal-detail-sessions');

        titleEl.textContent = `📋 ${userName} — Attendance`;
        listEl.innerHTML = '<p class="empty-state" style="padding:20px 0;">Loading…</p>';
        modal.classList.add('open');

        const startObj = new Date(dateFrom); startObj.setHours(0, 0, 0, 0);
        const endObj = new Date(dateTo); endObj.setHours(23, 59, 59, 999);

        const { data: entries } = await sb
            .from('time_entries')
            .select('*')
            .eq('user_id', userId)
            .gte('clock_in', startObj.toISOString())
            .lte('clock_in', endObj.toISOString())
            .not('clock_out', 'is', null)
            .order('clock_in', { ascending: false });

        const totalMs = (entries || []).reduce((sum, e) => sum + (new Date(e.clock_out) - new Date(e.clock_in)), 0);
        const totalPay = (totalMs / 3600000) * Number(rate);

        hoursEl.textContent = formatHours(totalMs);
        payEl.textContent = formatCurrency(totalPay);
        sessEl.textContent = (entries || []).length;

        const formattedSessions = (entries || []).map(e => {
            const dur = new Date(e.clock_out) - new Date(e.clock_in);
            const pay = (dur / 3600000) * Number(rate);
            return {
                date: new Date(e.clock_in).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }),
                branch: e.branch || '—',
                clockIn: formatTime(e.clock_in),
                clockOut: formatTime(e.clock_out),
                duration: formatHours(dur),
                pay: formatCurrency(pay)
            };
        });

        window._lastStaffDetailReport = {
            companyName: companyName || (window._lastSalaryReport ? window._lastSalaryReport.companyName : 'Company'),
            userName: userName,
            dateFrom: dateFrom,
            dateTo: dateTo,
            rate: Number(rate),
            totalHours: formatHours(totalMs),
            totalPay: formatCurrency(totalPay),
            totalSessions: (entries || []).length,
            sessions: formattedSessions
        };

        if (!entries || entries.length === 0) {
            listEl.innerHTML = '<p class="empty-state" style="padding:20px 0;">No sessions in this date range</p>';
            return;
        }

        listEl.innerHTML = `
          <table class="attendance-table" style="margin-top:8px;">
            <thead>
              <tr>
                <th>Date</th>
                <th>Branch</th>
                <th>Clock In</th>
                <th>Clock Out</th>
                <th>Duration</th>
                <th>Pay</th>
              </tr>
            </thead>
            <tbody>
              ${entries.map(e => {
            const dur = new Date(e.clock_out) - new Date(e.clock_in);
            const pay = (dur / 3600000) * Number(rate);
            const dateStr = new Date(e.clock_in).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
            const bBadge = e.branch ? `<span class="branch-badge">${e.branch}</span>` : '—';
            const autoBadge = e.auto_clocked_out ? ' <span class="auto-badge" title="Auto clocked out">⚠️</span>' : '';
            return `<tr>
                  <td>${dateStr}${autoBadge}</td>
                  <td>${bBadge}</td>
                  <td>${formatTime(e.clock_in)}</td>
                  <td>${formatTime(e.clock_out)}</td>
                  <td>${formatHours(dur)}</td>
                  <td style="color:var(--green); font-weight:600;">${formatCurrency(pay)}</td>
                </tr>`;
        }).join('')}
            </tbody>
          </table>`;
    };

    window.printStaffDetailReport = function () {
        const rpt = window._lastStaffDetailReport;
        if (!rpt || !rpt.sessions || rpt.sessions.length === 0) {
            toast('No report data to print', 'error');
            return;
        }

        const rowsHtml = rpt.sessions.map(s => `
            <tr>
                <td>${s.date}</td>
                <td>${s.branch}</td>
                <td>${s.clockIn}</td>
                <td>${s.clockOut}</td>
                <td>${s.duration}</td>
                <td style="text-align:right; font-weight:600; color:#16a34a;">${s.pay}</td>
            </tr>`).join('');

        const win = window.open('', '_blank', 'width=780,height=650');
        win.document.write(`<!DOCTYPE html><html><head>
            <meta charset="UTF-8">
            <title>${rpt.companyName} — ${rpt.userName} Salary Report</title>
            <style>
                * { box-sizing: border-box; margin: 0; padding: 0; }
                body { font-family: Arial, sans-serif; padding: 40px; color: #111; background: #fff; font-size: 13px; }
                .header-flex { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 20px; }
                h1 { font-size: 22px; color: #0f172a; margin-bottom: 4px; }
                .subtitle { font-size: 14px; font-weight: 600; color: #2563eb; }
                .sub-meta { color: #555; font-size: 12px; margin-top: 4px; }
                .summary-box { display: flex; gap: 16px; background: #f8fafc; border: 1px solid #e2e8f0; padding: 14px 20px; border-radius: 8px; margin-bottom: 24px; }
                .summary-item { flex: 1; text-align: center; }
                .summary-val { font-size: 18px; font-weight: 700; color: #0f172a; }
                .summary-val.pay { color: #16a34a; }
                .summary-lbl { font-size: 11px; color: #64748b; text-transform: uppercase; margin-top: 2px; }
                table { width: 100%; border-collapse: collapse; margin-top: 8px; }
                th { background: #0f172a; color: #fff; padding: 10px 12px; text-align: left; font-size: 12px; }
                td { padding: 9px 12px; border-bottom: 1px solid #e5e7eb; }
                tr:last-child td { border-bottom: none; }
                .footer { margin-top: 32px; font-size: 11px; color: #94a3b8; display: flex; justify-content: space-between; border-top: 1px solid #e2e8f0; padding-top: 12px; }
                @media print { .no-print { display: none; } }
            </style>
        </head><body>
            <div class="header-flex">
                <div>
                    <h1>${rpt.companyName}</h1>
                    <div class="subtitle">STAFF SALARY & ATTENDANCE REPORT</div>
                    <div class="sub-meta">Staff Member: <strong>${rpt.userName}</strong> &nbsp;·&nbsp; Rate: £${rpt.rate.toFixed(2)}/hr</div>
                    <div class="sub-meta">Period: ${rpt.dateFrom} to ${rpt.dateTo}</div>
                </div>
            </div>

            <div class="summary-box">
                <div class="summary-item">
                    <div class="summary-val">${rpt.totalHours}</div>
                    <div class="summary-lbl">Total Hours</div>
                </div>
                <div class="summary-item">
                    <div class="summary-val">${rpt.totalSessions}</div>
                    <div class="summary-lbl">Total Sessions</div>
                </div>
                <div class="summary-item">
                    <div class="summary-val pay">${rpt.totalPay}</div>
                    <div class="summary-lbl">Total Pay</div>
                </div>
            </div>

            <table>
                <thead><tr>
                    <th>Date</th>
                    <th>Branch</th>
                    <th>Clock In</th>
                    <th>Clock Out</th>
                    <th>Duration</th>
                    <th style="text-align:right;">Pay</th>
                </tr></thead>
                <tbody>${rowsHtml}</tbody>
            </table>

            <div class="footer">
                <span>Generated by StaffSync Payroll System</span>
                <span>Date: ${new Date().toLocaleString()}</span>
            </div>
            <br class="no-print">
            <button class="no-print" onclick="window.print()" style="padding:10px 24px; background:#0f172a; color:#fff; border:none; border-radius:6px; font-size:14px; cursor:pointer;">🖨️ Print / Save as PDF</button>
            <script>setTimeout(() => window.print(), 600);<\/script>
        </body></html>`);
        win.document.close();
    };

    window.downloadStaffDetailJPG = function () {
        const rpt = window._lastStaffDetailReport;
        if (!rpt || !rpt.sessions || rpt.sessions.length === 0) {
            toast('No report data to download', 'error');
            return;
        }

        generateReportJPG({
            companyName: rpt.companyName,
            docType: 'STAFF SALARY REPORT',
            subtitle: 'Period: ' + rpt.dateFrom + ' to ' + rpt.dateTo,
            staffInfo: 'Staff Member: ' + rpt.userName + ' (Rate: £' + Number(rpt.rate).toFixed(2) + '/hr)',
            headers: ['Date', 'Branch', 'Clock In', 'Clock Out', 'Duration', 'Pay'],
            colWidths: [170, 170, 160, 160, 180, 180],
            aligns: ['left', 'left', 'center', 'center', 'center', 'right'],
            rows: rpt.sessions.map(s => [s.date, s.branch, s.clockIn, s.clockOut, s.duration, s.pay]),
            totals: [
                { label: 'Total Hours', value: rpt.totalHours, color: '#2563eb' },
                { label: 'Total Sessions', value: rpt.totalSessions, color: '#0f172a' },
                { label: 'Total Pay', value: rpt.totalPay, color: '#16a34a' }
            ],
            filename: 'Salary_Report_' + rpt.userName.replace(/\s+/g, '_')
        });
    };

    // ── Company Settings ────────────────────────────────
    $('#form-company-settings').addEventListener('submit', async (e) => {
        e.preventDefault();
        const session = getSession();
        if (!session) return;

        const name = $('#setting-company-name').value.trim();
        const hourlyRate = parseFloat($('#setting-hourly-rate').value) || 0;

        const { error } = await sb.from('companies').update({ name, hourly_rate: hourlyRate }).eq('id', session.company_id);
        if (error) {
            toast('Failed to save settings: ' + error.message, 'error');
            return;
        }
        toast('Settings saved ✅');
    });

    // ── Branches Settings ───────────────────────────────
    async function renderBranchesSettings(company) {
        const container = $('#branches-list');
        const branches = company.branches || [];

        // Populate filter dropdown
        const filterSelect = $('#attendance-branch-filter');
        filterSelect.innerHTML = '<option value="all">All Branches</option>';
        branches.forEach(b => {
            filterSelect.innerHTML += `<option value="${b}">${b}</option>`;
        });

        if (branches.length === 0) {
            container.innerHTML = '<p style="color:var(--text-muted); font-size:14px;">No branches added yet.</p>';
            return;
        }

        container.innerHTML = branches.map(b => `
      <div style="display:flex; justify-content:space-between; align-items:center; background:rgba(255,255,255,0.05); padding:8px 12px; border-radius:6px; margin-bottom:4px;">
        <span>${b}</span>
        <button class="btn btn-sm btn-outline" style="color:var(--red); border-color:var(--red-dim);" onclick="window.removeBranch('${b}')">Remove</button>
      </div>
    `).join('');
    }

    $('#btn-add-branch').addEventListener('click', async (e) => {
        e.preventDefault();
        const session = getSession();
        if (!session) return;

        const input = $('#new-branch-name');
        const name = input.value.trim();
        if (!name) return;

        const { data: company } = await sb.from('companies').select('*').eq('id', session.company_id).single();
        if (!company) return;

        const branches = company.branches || [];
        if (!branches.includes(name)) {
            branches.push(name);
            await sb.from('companies').update({ branches }).eq('id', session.company_id);
            toast('Branch added 🏢');
            input.value = '';
            const updatedCompany = { ...company, branches };
            await renderBranchesSettings(updatedCompany);
            await renderOwnerAttendance(updatedCompany);
        }
    });

    window.removeBranch = async function (branchName) {
        if (!confirm(`Remove branch "${branchName}"?`)) return;
        const session = getSession();
        const { data: company } = await sb.from('companies').select('*').eq('id', session.company_id).single();
        if (!company) return;

        const branches = (company.branches || []).filter(b => b !== branchName);
        await sb.from('companies').update({ branches }).eq('id', session.company_id);
        toast('Branch removed');
        const updatedCompany = { ...company, branches };
        await renderBranchesSettings(updatedCompany);
        await renderOwnerAttendance(updatedCompany);
    };

    // ── Delete Selected / All Records (Owner Settings) ──
    let _deleteRecordsMode = 'range'; // 'range' | 'all'

    function getSelectedDeleteTypes() {
        return {
            attendance: Boolean($('#del-type-attendance')?.checked),
            submissions: Boolean($('#del-type-submissions')?.checked),
            notifications: Boolean($('#del-type-notifications')?.checked)
        };
    }

    function getDeleteDateBounds() {
        const fromVal = $('#delete-record-from')?.value;
        const toVal = $('#delete-record-to')?.value;
        if (!fromVal || !toVal) return null;
        const startObj = new Date(fromVal);
        startObj.setHours(0, 0, 0, 0);
        const endObj = new Date(toVal);
        endObj.setHours(23, 59, 59, 999);
        return { startISO: startObj.toISOString(), endISO: endObj.toISOString(), fromVal, toVal };
    }

    async function countTableForDelete(tableName, dateColumn, companyId, bounds) {
        let q = sb.from(tableName).select('id', { count: 'exact', head: true }).eq('company_id', companyId);
        if (_deleteRecordsMode === 'range' && bounds) {
            q = q.gte(dateColumn, bounds.startISO).lte(dateColumn, bounds.endISO);
        }
        const { count, error } = await q;
        if (error) return 0;
        return count || 0;
    }

    async function refreshDeleteRecordsPreview() {
        const previewEl = $('#delete-records-preview');
        const confirmBtn = $('#btn-confirm-delete-records');
        if (!previewEl) return;

        const session = getSession();
        if (!session || session.role !== 'owner' || !session.company_id) return;

        const types = getSelectedDeleteTypes();
        if (!types.attendance && !types.submissions && !types.notifications) {
            previewEl.textContent = 'Select at least one record type above.';
            if (confirmBtn) confirmBtn.disabled = true;
            return;
        }

        let bounds = null;
        if (_deleteRecordsMode === 'range') {
            bounds = getDeleteDateBounds();
            if (!bounds) {
                previewEl.textContent = 'Please select both Date From and Date To.';
                if (confirmBtn) confirmBtn.disabled = true;
                return;
            }
            if (bounds.fromVal > bounds.toVal) {
                previewEl.textContent = 'Date From cannot be after Date To.';
                if (confirmBtn) confirmBtn.disabled = true;
                return;
            }
        }

        previewEl.textContent = 'Counting matching records…';
        const parts = [];
        let total = 0;

        if (types.attendance) {
            const c = await countTableForDelete('time_entries', 'clock_in', session.company_id, bounds);
            parts.push(`${c} attendance`);
            total += c;
        }
        if (types.submissions) {
            const c = await countTableForDelete('submissions', 'created_at', session.company_id, bounds);
            parts.push(`${c} submission`);
            total += c;
        }
        if (types.notifications) {
            const c = await countTableForDelete('notifications', 'created_at', session.company_id, bounds);
            parts.push(`${c} notification`);
            total += c;
        }

        previewEl.textContent = total > 0
            ? `Found ${total} matching record(s): ${parts.join(', ')}.`
            : 'No matching records found for this selection.';
        if (confirmBtn) confirmBtn.disabled = (total === 0);
    }

    function setDeleteRecordsMode(mode) {
        _deleteRecordsMode = mode;
        const rangeBtn = $('#btn-mode-date-range');
        const allBtn = $('#btn-mode-delete-all');
        const rangeBox = $('#delete-date-range-fields');
        const warnBox = $('#delete-all-warning-box');
        const confirmBtn = $('#btn-confirm-delete-records');

        if (rangeBtn) rangeBtn.classList.toggle('active', mode === 'range');
        if (allBtn) allBtn.classList.toggle('active', mode === 'all');
        if (rangeBox) rangeBox.style.display = mode === 'range' ? 'block' : 'none';
        if (warnBox) warnBox.style.display = mode === 'all' ? 'block' : 'none';
        if (confirmBtn) {
            confirmBtn.textContent = mode === 'all' ? '⚠️ Delete All Records' : '🗑️ Delete Selected Date Records';
        }
        refreshDeleteRecordsPreview();
    }

    const btnOpenDeleteRecords = $('#btn-open-delete-records');
    if (btnOpenDeleteRecords) {
        btnOpenDeleteRecords.addEventListener('click', () => {
            const modal = $('#modal-delete-records');
            if (!modal) return;
            const todayStr = new Date().toISOString().split('T')[0];
            if ($('#delete-record-from') && !$('#delete-record-from').value) $('#delete-record-from').value = todayStr;
            if ($('#delete-record-to') && !$('#delete-record-to').value) $('#delete-record-to').value = todayStr;
            setDeleteRecordsMode('range');
            modal.classList.add('open');
        });
    }

    ['btn-close-delete-records', 'btn-cancel-delete-records'].forEach(id => {
        const el = $('#' + id);
        if (el) el.addEventListener('click', () => $('#modal-delete-records')?.classList.remove('open'));
    });

    const modalDeleteRecords = $('#modal-delete-records');
    if (modalDeleteRecords) {
        modalDeleteRecords.addEventListener('click', (e) => {
            if (e.target === modalDeleteRecords) modalDeleteRecords.classList.remove('open');
        });
    }

    if ($('#btn-mode-date-range')) $('#btn-mode-date-range').addEventListener('click', () => setDeleteRecordsMode('range'));
    if ($('#btn-mode-delete-all')) $('#btn-mode-delete-all').addEventListener('click', () => setDeleteRecordsMode('all'));

    ['delete-record-from', 'delete-record-to', 'del-type-attendance', 'del-type-submissions', 'del-type-notifications'].forEach(id => {
        const el = $('#' + id);
        if (el) el.addEventListener('change', refreshDeleteRecordsPreview);
    });

    const btnConfirmDeleteRecords = $('#btn-confirm-delete-records');
    if (btnConfirmDeleteRecords) {
        btnConfirmDeleteRecords.addEventListener('click', async () => {
            const session = getSession();
            if (!session || session.role !== 'owner' || !session.company_id) {
                toast('Only the company owner can delete records.', 'error');
                return;
            }

            const types = getSelectedDeleteTypes();
            if (!types.attendance && !types.submissions && !types.notifications) {
                toast('Please select at least one record type.', 'error');
                return;
            }

            let bounds = null;
            if (_deleteRecordsMode === 'range') {
                bounds = getDeleteDateBounds();
                if (!bounds) {
                    toast('Please select both Date From and Date To.', 'error');
                    return;
                }
                if (bounds.fromVal > bounds.toVal) {
                    toast('Date From cannot be after Date To.', 'error');
                    return;
                }
            }

            const scopeText = _deleteRecordsMode === 'all'
                ? 'ALL selected records for your entire company'
                : `selected records from ${bounds.fromVal} to ${bounds.toVal}`;

            if (!confirm(`Are you sure you want to permanently delete ${scopeText}? This cannot be undone.`)) {
                return;
            }

            btnConfirmDeleteRecords.disabled = true;
            btnConfirmDeleteRecords.textContent = 'Deleting…';

            try {
                const runDelete = async (tableName, dateColumn) => {
                    let q = sb.from(tableName).delete().eq('company_id', session.company_id);
                    if (_deleteRecordsMode === 'range' && bounds) {
                        q = q.gte(dateColumn, bounds.startISO).lte(dateColumn, bounds.endISO);
                    }
                    const { error } = await q;
                    if (error) throw error;
                };

                if (types.attendance) await runDelete('time_entries', 'clock_in');
                if (types.submissions) await runDelete('submissions', 'created_at');
                if (types.notifications) await runDelete('notifications', 'created_at');

                $('#modal-delete-records')?.classList.remove('open');
                toast('Selected records deleted 🗑️');

                const { data: company } = await sb.from('companies').select('*').eq('id', session.company_id).single();
                if (company) {
                    await renderOwnerAttendance(company);
                    await renderSalaryReport(company);
                    await renderActiveStaffs(company);
                    await renderOwnerSubmissions(company);
                }
            } catch (err) {
                console.error('Delete records error:', err);
                toast('Failed to delete records: ' + (err.message || 'Unknown error'), 'error');
            } finally {
                btnConfirmDeleteRecords.disabled = false;
                btnConfirmDeleteRecords.textContent = _deleteRecordsMode === 'all'
                    ? '⚠️ Delete All Records'
                    : '🗑️ Delete Selected Date Records';
            }
        });
    }

    // ── Owner Attendance Tab ────────────────────────────
    async function renderOwnerAttendance(company) {
        const container = $('#owner-attendance-list');
        const period = $('#attendance-period').value;
        const branchFilter = $('#attendance-branch-filter').value;
        const now = new Date();
        let periodStart, periodEnd;

        if (period === 'custom') {
            const fromVal = $('#attendance-date-from').value;
            const toVal = $('#attendance-date-to').value;
            if (!fromVal || !toVal) {
                container.innerHTML = '<p class="empty-state">Please select both Date From and Date To</p>';
                return;
            }
            periodStart = new Date(fromVal); periodStart.setHours(0, 0, 0, 0);
            periodEnd = new Date(toVal); periodEnd.setHours(23, 59, 59, 999);
        } else {
            if (period === 'daily') periodStart = startOfDay(now);
            else if (period === 'weekly') periodStart = startOfWeek(now);
            else periodStart = startOfMonth(now);
            periodEnd = now;
        }

        let query = sb
            .from('time_entries')
            .select('*, users!inner(name)')
            .eq('company_id', company.id)
            .gte('clock_in', periodStart.toISOString())
            .lte('clock_in', periodEnd.toISOString())
            .order('clock_in', { ascending: false });

        if (branchFilter && branchFilter !== 'all') {
            query = query.eq('branch', branchFilter);
        }

        const { data: entries, error } = await query;
        if (error) {
            console.error(error);
            container.innerHTML = '<p class="empty-state">Error loading attendance</p>';
            return;
        }

        if (!entries || entries.length === 0) {
            container.innerHTML = '<p class="empty-state">No attendance logs found for this period</p>';
            return;
        }

        const formatEditableDate = (iso) => {
            if (!iso) return '';
            const d = new Date(iso);
            const pad = n => String(n).padStart(2, '0');
            return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
        };

        let html = '';

        entries.forEach(e => {
            const dur = e.clock_out ? new Date(e.clock_out) - new Date(e.clock_in) : null;
            const userName = e.users ? e.users.name : 'Unknown';
            const bBadge = e.branch ? `<span class="branch-badge">${e.branch}</span>` : '';
            const autoBadge = e.auto_clocked_out ? ' <span class="auto-badge" title="Auto clocked out">⚠️</span>' : '';
            const durText = dur ? formatHours(dur) : '<span style="color:var(--green);font-weight:600;">● Active</span>';

            const inVal = formatEditableDate(e.clock_in);
            const outVal = formatEditableDate(e.clock_out);

            html += `
            <div class="att-card">
              <div class="att-card-top">
                <span class="att-name">${userName}${autoBadge}</span>
                <span class="att-meta">${bBadge} <span class="att-dur">${durText}</span></span>
              </div>
              <div class="att-card-inputs">
                <div class="att-field">
                  <span class="att-label">In</span>
                  <input type="datetime-local" class="att-input" id="edit-in-${e.id}" value="${inVal}">
                </div>
                <div class="att-field">
                  <span class="att-label">Out</span>
                  <input type="datetime-local" class="att-input" id="edit-out-${e.id}" value="${outVal}">
                </div>
              </div>
              <div class="att-card-actions">
                <button class="btn btn-save-sm" onclick="window.saveAttendanceEdit('${e.id}')">✓ Save</button>
                <button class="btn btn-sm btn-outline att-del-btn" onclick="window.deleteAttendanceEntry('${e.id}')">🗑 Delete</button>
              </div>
            </div>`;
        });

        container.innerHTML = html;
    }

    window.saveAttendanceEdit = async function (entryId) {
        const inVal = $('#edit-in-' + entryId).value;
        const outVal = $('#edit-out-' + entryId).value;

        if (!inVal) {
            toast('Clock-in time is required', 'error');
            return;
        }

        const payload = { clock_in: new Date(inVal).toISOString() };
        if (outVal) {
            payload.clock_out = new Date(outVal).toISOString();
            payload.auto_clocked_out = false;
        } else {
            payload.clock_out = null;
        }

        const { error } = await sb.from('time_entries').update(payload).eq('id', entryId);
        if (error) { toast('Failed to save attendance', 'error'); return; }

        toast('Attendance updated ✅');
        const session = getSession();
        const { data: company } = await sb.from('companies').select('*').eq('id', session.company_id).single();
        await renderOwnerAttendance(company);
        await renderSalaryReport(company);
    };

    window.deleteAttendanceEntry = async function (entryId) {
        if (!confirm('Delete this attendance record? This cannot be undone.')) return;
        const { error } = await sb.from('time_entries').delete().eq('id', entryId);
        if (error) { toast('Failed to delete record', 'error'); return; }
        toast('Record deleted 🗑', 'success');
        const session = getSession();
        const { data: company } = await sb.from('companies').select('*').eq('id', session.company_id).single();
        await renderOwnerAttendance(company);
        await renderSalaryReport(company);
    };

    // ─────────────────────────────────────────────────────
    // OWNER: TASK MANAGEMENT
    // ─────────────────────────────────────────────────────
    $('#form-create-task').addEventListener('submit', async (e) => {
        e.preventDefault();
        const session = getSession();
        if (!session) return;

        const title = $('#task-title').value.trim();
        const description = $('#task-description').value.trim();
        const rewardPoints = parseInt($('#task-reward').value) || 0;

        if (rewardPoints < 1) {
            toast('Reward points must be at least 1', 'error');
            return;
        }

        const { error } = await sb.from('tasks').insert({
            title,
            description,
            reward_points: rewardPoints,
            company_id: session.company_id,
        });

        if (error) {
            toast('Failed to create task: ' + error.message, 'error');
            return;
        }

        toast('Task created! 🎯');
        $('#form-create-task').reset();

        const { data: company } = await sb.from('companies').select('*').eq('id', session.company_id).single();

        // --> TRIGGER NOTIFICATIONS TO STAFF
        const { data: staffList } = await sb
            .from('join_requests')
            .select('user_id')
            .eq('company_id', session.company_id)
            .eq('status', 'APPROVED');

        if (staffList && staffList.length > 0) {
            const notifs = staffList.map(s => ({
                user_id: s.user_id,
                company_id: session.company_id,
                title: 'New Task Available! 🎯',
                message: `${session.name} just posted: ${title}`
            }));
            await sb.from('notifications').insert(notifs);
        }

        await renderOwnerTasks(company);
    });

    async function renderOwnerTasks(company) {
        const container = $('#owner-tasks-list');
        const { data: tasks, error } = await sb
            .from('tasks')
            .select('*')
            .eq('company_id', company.id)
            .order('created_at', { ascending: false });

        if (error) {
            console.error('renderOwnerTasks error:', error);
            container.innerHTML = '<p class="empty-state">Error loading tasks</p>';
            return;
        }

        if (!tasks || tasks.length === 0) {
            container.innerHTML = '<p class="empty-state">No tasks created yet</p>';
            return;
        }

        container.innerHTML = tasks.map(t => `
      <div class="task-item">
        <div class="task-info">
          <h4>${t.title}</h4>
          <p>${t.description}</p>
          <span class="task-reward-badge">🎯 ${t.reward_points} points</span>
        </div>
        <div class="task-actions">
          <button class="btn btn-delete-task" onclick="window.deleteTask('${t.id}')">🗑️ Delete</button>
        </div>
      </div>
    `).join('');
    }

    window.deleteTask = async function (taskId) {
        if (!confirm('Delete this task? Any pending submissions will remain.')) return;
        const { error } = await sb.from('tasks').delete().eq('id', taskId);
        if (error) {
            toast('Failed to delete task: ' + error.message, 'error');
            return;
        }
        toast('Task deleted 🗑️');

        const session = getSession();
        const { data: company } = await sb.from('companies').select('*').eq('id', session.company_id).single();
        await renderOwnerTasks(company);
    };

    // ─────────────────────────────────────────────────────
    // OWNER: SUBMISSION REVIEW
    // ─────────────────────────────────────────────────────
    async function renderOwnerSubmissions(company) {
        // Use left join so submissions still show even if task was deleted
        const { data: allSubs, error } = await sb
            .from('submissions')
            .select('*, users(name), tasks(title, reward_points)')
            .eq('company_id', company.id)
            .order('created_at', { ascending: false });

        if (error) console.error('renderOwnerSubmissions error:', error);
        const submissions = allSubs || [];

        const pending = (submissions || []).filter(s => s.status === 'PENDING');
        const approved = (submissions || []).filter(s => s.status === 'APPROVED');

        // Pending
        const pendingContainer = $('#owner-submissions-pending');
        if (pending.length === 0) {
            pendingContainer.innerHTML = '<p class="empty-state">No pending submissions 🎉</p>';
        } else {
            pendingContainer.innerHTML = pending.map(s => `
        <div class="submission-item">
          <img class="submission-thumb" src="${s.image}" alt="Proof" onclick="window.viewImage('${s.id}')">
          <div class="submission-info">
            <h4>${s.tasks ? s.tasks.title : 'Deleted Task'}</h4>
            <div class="sub-meta">By ${s.users ? s.users.name : 'Unknown'} · ${formatDate(s.created_at)}</div>
            ${s.note ? `<div class="sub-note">"${s.note}"</div>` : ''}
            <span class="task-reward-badge" style="margin-top:6px;">🎯 ${s.tasks ? s.tasks.reward_points : 0} points</span>
          </div>
          <div class="submission-actions">
            <button class="btn btn-approve" onclick="window.approveSubmission('${s.id}', '${s.user_id}', '${s.task_id}')">✅</button>
            <button class="btn btn-reject" onclick="window.rejectSubmission('${s.id}')">❌</button>
          </div>
        </div>`).join('');
        }

        // Approved
        const approvedContainer = $('#owner-submissions-approved');
        if (approved.length === 0) {
            approvedContainer.innerHTML = '<p class="empty-state">No approved submissions yet</p>';
        } else {
            approvedContainer.innerHTML = approved.slice(0, 20).map(s => `
        <div class="submission-item">
          <img class="submission-thumb" src="${s.image}" alt="Proof" onclick="window.viewImage('${s.id}')">
          <div class="submission-info">
            <h4>${s.tasks ? s.tasks.title : 'Deleted Task'}</h4>
            <div class="sub-meta">By ${s.users ? s.users.name : 'Unknown'} · ${formatDate(s.created_at)}</div>
            ${s.note ? `<div class="sub-note">"${s.note}"</div>` : ''}
          </div>
          <span class="submission-status approved">✅ Approved</span>
        </div>`).join('');
        }
    }

    window.approveSubmission = async function (subId, userId, taskId) {
        await sb.from('submissions').update({ status: 'APPROVED' }).eq('id', subId);

        // Auto-reject any other pending submissions for this task
        await sb.from('submissions')
            .update({ status: 'REJECTED' })
            .eq('task_id', taskId)
            .eq('status', 'PENDING')
            .neq('id', subId);

        // Mark task as completed
        await sb.from('tasks').update({ completed: true }).eq('id', taskId);

        // Get task reward points
        const { data: task } = await sb.from('tasks').select('reward_points').eq('id', taskId).single();
        if (task) {
            const { data: user } = await sb.from('users').select('total_points').eq('id', userId).single();
            const currentPoints = user.total_points || 0;
            await sb.from('users').update({ total_points: currentPoints + task.reward_points }).eq('id', userId);
        }

        toast('Submission approved! Task completed \u2705');

        const session = getSession();
        const { data: company } = await sb.from('companies').select('*').eq('id', session.company_id).single();
        await renderOwnerSubmissions(company);
        await renderStaffList(company);
        await renderOwnerTasks(company);
    };

    window.rejectSubmission = async function (subId) {
        await sb.from('submissions').update({ status: 'REJECTED' }).eq('id', subId);
        toast('Submission rejected ❌');

        const session = getSession();
        const { data: company } = await sb.from('companies').select('*').eq('id', session.company_id).single();
        await renderOwnerSubmissions(company);
    };

    // Image viewer
    let viewerImageCache = {};

    window.viewImage = async function (subId) {
        if (viewerImageCache[subId]) {
            $('#viewer-image').src = viewerImageCache[subId];
        } else {
            const { data: sub } = await sb.from('submissions').select('image').eq('id', subId).single();
            if (sub) {
                viewerImageCache[subId] = sub.image;
                $('#viewer-image').src = sub.image;
            }
        }
        $('#modal-image-viewer').classList.add('open');
    };

    $('#btn-close-image-viewer').addEventListener('click', () => {
        $('#modal-image-viewer').classList.remove('open');
    });

    $('#modal-image-viewer').addEventListener('click', (e) => {
        if (e.target === $('#modal-image-viewer')) {
            $('#modal-image-viewer').classList.remove('open');
        }
    });

    // ─────────────────────────────────────────────────────
    // STAFF DASHBOARD
    // ─────────────────────────────────────────────────────
    let elapsedInterval = null;
    let currentActiveEntry = null;
    let cachedRecentEntries = []; // module-level cache for recent entries

    async function enterStaffDashboard(user) {
        showView('view-staff-dashboard');

        const { data: company } = await sb.from('companies').select('*').eq('id', user.company_id).single();
        if (!company) return;

        $('#staff-name').textContent = user.name;
        $('#staff-avatar').textContent = user.name.charAt(0).toUpperCase();
        $('#staff-company-name').textContent = company.name;
        $('#staff-hourly-rate').textContent = formatCurrency(company.hourly_rate) + '/hr';

        // Branch selection is now handled via QR code scan — no manual dropdown needed

        initTabs($('#view-staff-dashboard'));
        startLiveClock();

        // Check for active clock-in
        const { data: active } = await sb
            .from('time_entries')
            .select('*')
            .eq('user_id', user.id)
            .is('clock_out', null)
            .maybeSingle();

        if (active) {
            currentActiveEntry = active;
            setClockedInState(true);
            startElapsedTimer(new Date(active.clock_in));
        } else {
            currentActiveEntry = null;
            setClockedInState(false);
        }

        await loadEntriesCache(user);
        renderTodayEntries();
        await renderHoursSummary(user, company);
        await renderEarningsSummary(user, company);
        await renderStaffTasks(company, user);
        await renderStaffRewards(user);

        // Profile tab
        const staffEl = $('#staff-name');
        if (staffEl) staffEl.textContent = user.name;
        setAvatar('#staff-avatar', user);
        $('#staff-profile-name').textContent = user.name;
        $('#staff-profile-email').textContent = user.email;
        setAvatarLarge('#staff-profile-avatar-preview', user);

        // Profile upload
        $('#staff-profile-upload').onchange = (e) => handleProfileUpload(e, user, '#staff-avatar', '#staff-profile-avatar-preview');
        $('#btn-staff-profile-logout').onclick = logout;
        // btn-staff-switch-account is handled by the global document click listener (opens modal)

        // Hours filter buttons
        $('#btn-hours-filter-apply').addEventListener('click', async () => {
            const from = $('#hours-filter-from').value;
            const to = $('#hours-filter-to').value;
            if (!from || !to) { toast('Please select both From and To dates', 'error'); return; }
            await renderHoursSummary(user, company, from, to);
        });
        $('#btn-hours-filter-clear').addEventListener('click', async () => {
            $('#hours-filter-from').value = '';
            $('#hours-filter-to').value = '';
            const summaryEl = $('#hours-filter-summary');
            if (summaryEl) summaryEl.style.display = 'none';
            await renderHoursSummary(user, company);
        });

        // Process any pending QR clock action (from deep-link scan before login)
        await processPendingQR();
    }

    function setClockedInState(isClockedIn) {
        const status = $('#clock-status');
        const qrBtn = $('#btn-open-qr-scanner');
        const qrSub = $('#qr-btn-status');
        const nfcBtn = $('#btn-tap-nfc');
        const nfcSub = $('#nfc-btn-status');

        if (isClockedIn) {
            status.textContent = '🟢 Currently clocked in';
            status.style.color = 'var(--green)';
            if (qrBtn) qrBtn.classList.add('clocked-in');
            if (qrSub) qrSub.textContent = 'Scan QR code to Clock Out';
            if (nfcBtn) nfcBtn.classList.add('clocked-in');
            if (nfcSub) nfcSub.textContent = 'Tap NFC tag to Clock Out';
        } else {
            status.textContent = 'Not clocked in';
            status.style.color = 'var(--text-muted)';
            $('#clock-elapsed').textContent = '';
            if (qrBtn) qrBtn.classList.remove('clocked-in');
            if (qrSub) qrSub.textContent = 'Point camera at your branch QR code';
            if (nfcBtn) nfcBtn.classList.remove('clocked-in');
            if (nfcSub) nfcSub.textContent = 'Hold phone near branch NFC tag';
        }
    }

    function startElapsedTimer(startTime) {
        clearInterval(elapsedInterval);
        function tick() {
            const diff = Date.now() - startTime.getTime();
            $('#clock-elapsed').textContent = formatHours(diff);

            const remaining = AUTO_CLOCK_OUT_MS - diff;
            if (remaining > 0 && remaining < 15 * 60 * 1000) {
                const mins = Math.ceil(remaining / 60000);
                $('#clock-status').textContent = `⚠️ Auto clock-out in ${mins} min`;
                $('#clock-status').style.color = 'var(--yellow)';
            }
        }
        tick();
        elapsedInterval = setInterval(tick, 1000);
    }

    $('#btn-clock-in').addEventListener('click', async () => {
        const session = getSession();
        if (!session) return;

        const branchSelect = $('#clock-branch-select');
        let branch = null;
        if (branchSelect.options.length > 0 && branchSelect.parentElement.style.display !== 'none') {
            branch = branchSelect.value;
            if (!branch) {
                toast('Please select a branch first', 'error');
                return;
            }
        }

        const { data: entry, error } = await sb.from('time_entries').insert({
            user_id: session.id,
            company_id: session.company_id,
            clock_in: new Date().toISOString(),
            clock_out: null,
            auto_clocked_out: false,
            branch: branch
        }).select().single();

        if (error) {
            toast('Clock in failed: ' + error.message, 'error');
            return;
        }

        currentActiveEntry = entry;
        // Prepend new entry to cache so it shows immediately
        cachedRecentEntries = [entry, ...cachedRecentEntries].slice(0, 20);
        setClockedInState(true);
        startElapsedTimer(new Date(entry.clock_in));
        toast('Clocked in! 🟢');
        renderTodayEntries();

        // Send email + in-app notification to company owner
        sendClockNotificationEmail(session.id, session.company_id, 'in', branch, entry.clock_in);
        notifyOwnerClockEvent(session, 'in', branch, entry.clock_in);
    });

    // Clock Out
    $('#btn-clock-out').addEventListener('click', async () => {
        const session = getSession();
        if (!session || !currentActiveEntry) return;

        const clockOut = new Date().toISOString();
        const prevBranch = currentActiveEntry.branch;
        await sb.from('time_entries').update({ clock_out: clockOut }).eq('id', currentActiveEntry.id);

        clearInterval(elapsedInterval);
        // Update the cached entry with the clock-out time
        const idx = cachedRecentEntries.findIndex(e => e.id === currentActiveEntry.id);
        if (idx !== -1) cachedRecentEntries[idx] = { ...cachedRecentEntries[idx], clock_out: clockOut };
        currentActiveEntry = null;
        setClockedInState(false);
        toast('Clocked out! 🔴');
        renderTodayEntries();

        const { data: company } = await sb.from('companies').select('*').eq('id', session.company_id).single();
        await renderHoursSummary(session, company);
        await renderEarningsSummary(session, company);

        // Send email + in-app notification to company owner
        sendClockNotificationEmail(session.id, session.company_id, 'out', prevBranch, clockOut);
        notifyOwnerClockEvent(session, 'out', prevBranch, clockOut);
    });

    // ── Load Entries into Cache (called once on dashboard init) ──────────
    async function loadEntriesCache(user) {
        try {
            const { data: fetched, error } = await sb
                .from('time_entries')
                .select('id, user_id, clock_in, clock_out, branch, auto_clocked_out, created_at')
                .eq('user_id', user.id)
                .order('clock_in', { ascending: false })
                .limit(20);

            if (error) {
                console.error('[loadEntriesCache] Supabase error:', error);
                // Don't wipe existing cache on error
                return;
            }

            console.log('[loadEntriesCache] fetched:', fetched ? fetched.length : 'null', 'rows for user', user.id);
            cachedRecentEntries = fetched || [];
        } catch (e) {
            console.error('[loadEntriesCache] Exception:', e);
        }
    }

    // ── Recent Entries — renders from cache only, no DB call ─────────────
    function renderTodayEntries() {
        const container = $('#today-entries-list');

        // Build display list from cache, ensuring active entry is at top
        let entries = [...cachedRecentEntries];
        if (currentActiveEntry) {
            const alreadyIn = entries.some(e => e.id === currentActiveEntry.id);
            if (!alreadyIn) entries = [currentActiveEntry, ...entries];
        }
        entries = entries.slice(0, 5);

        if (entries.length === 0) {
            container.innerHTML = '<p class="empty-state">No clock-in history yet</p>';
            return;
        }

        container.innerHTML = entries.map(e => {
            const dur = e.clock_out ? new Date(e.clock_out) - new Date(e.clock_in) : null;
            const autoBadge = e.auto_clocked_out ? '<span class="auto-badge">\u26a0\ufe0f Auto</span>' : '';
            const bBadge = e.branch ? `<span class="branch-badge">${e.branch}</span>` : '';
            const inDate = new Date(e.clock_in);
            const dayName = inDate.toLocaleDateString('en-GB', { weekday: 'short' });
            return `
        <div class="entry-row">
          <span class="entry-time">${dayName} ${formatTime(e.clock_in)} \u2192 ${e.clock_out ? formatTime(e.clock_out) : '<span style="color:var(--green);">Active \u25cf</span>'}${autoBadge}${bBadge}</span>
          <span class="entry-duration">${dur ? formatHours(dur) : '\u23f1\ufe0f Running\u2026'}</span>
        </div>`;
        }).join('');
    }

    // ── Hours Summary ───────────────────────────────────
    async function renderHoursSummary(user, company, filterFrom, filterTo) {
        const now = new Date();
        const isFiltered = filterFrom && filterTo;
        const rate = company ? Number(company.hourly_rate) : 0;

        // Always recalculate the Today/Week/Month stat cards from live data
        const { data: monthEntries } = await sb
            .from('time_entries')
            .select('*')
            .eq('user_id', user.id)
            .gte('clock_in', startOfMonth(now).toISOString());

        const allEntries = monthEntries || [];
        $('#stat-today-hours').textContent = formatHours(totalHoursInPeriod(allEntries, user.id, startOfDay(now)));
        $('#stat-week-hours').textContent = formatHours(totalHoursInPeriod(allEntries, user.id, startOfWeek(now)));
        $('#stat-month-hours').textContent = formatHours(totalHoursInPeriod(allEntries, user.id, startOfMonth(now)));

        // Build history query — filtered or recent 30
        let histQuery = sb
            .from('time_entries')
            .select('*')
            .eq('user_id', user.id)
            .order('clock_in', { ascending: false });

        if (isFiltered) {
            const startObj = new Date(filterFrom); startObj.setHours(0, 0, 0, 0);
            const endObj = new Date(filterTo); endObj.setHours(23, 59, 59, 999);
            histQuery = histQuery
                .gte('clock_in', startObj.toISOString())
                .lte('clock_in', endObj.toISOString());
        } else {
            histQuery = histQuery.limit(30);
        }

        const { data: hist } = await histQuery;

        const completedHist = (hist || []).filter(e => e.clock_out);
        const staffRate = (user.hourly_rate != null && Number(user.hourly_rate) > 0)
            ? Number(user.hourly_rate)
            : (company ? Number(company.hourly_rate) : 0);

        const totalMs = completedHist.reduce((s, e) => s + (new Date(e.clock_out) - new Date(e.clock_in)), 0);
        const totalPay = (totalMs / 3600000) * staffRate;

        // Filtered totals summary card
        const summaryEl = $('#hours-filter-summary');
        if (isFiltered && summaryEl) {
            $('#filter-total-hours').textContent = formatHours(totalMs);
            $('#filter-total-pay').textContent = formatCurrency(totalPay);
            $('#filter-total-sessions').textContent = completedHist.length;
            summaryEl.style.display = 'block';
        } else if (summaryEl) {
            summaryEl.style.display = 'none';
        }

        const fromStr = isFiltered ? filterFrom : (hist && hist.length > 0 ? new Date(hist[hist.length - 1].clock_in).toISOString().split('T')[0] : new Date().toISOString().split('T')[0]);
        const toStr = isFiltered ? filterTo : new Date().toISOString().split('T')[0];

        window._lastStaffMySalaryReport = {
            companyName: company ? company.name : 'Company',
            userName: user.name,
            userEmail: user.email,
            dateFrom: fromStr,
            dateTo: toStr,
            rate: staffRate,
            totalHours: formatHours(totalMs),
            totalPay: formatCurrency(totalPay),
            totalSessions: completedHist.length,
            sessions: completedHist.map(e => {
                const dur = new Date(e.clock_out) - new Date(e.clock_in);
                const pay = (dur / 3600000) * staffRate;
                return {
                    date: new Date(e.clock_in).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }),
                    branch: e.branch || '—',
                    clockIn: formatTime(e.clock_in),
                    clockOut: formatTime(e.clock_out),
                    duration: formatHours(dur),
                    pay: formatCurrency(pay)
                };
            })
        };

        // Render history list
        const histContainer = $('#hours-history-list');
        if (!hist || hist.length === 0) {
            histContainer.innerHTML = isFiltered
                ? '<p class="empty-state">No sessions found in this date range</p>'
                : '<p class="empty-state">No history yet</p>';
            return;
        }

        histContainer.innerHTML = hist.map(e => {
            const dur = e.clock_out
                ? new Date(e.clock_out) - new Date(e.clock_in)
                : new Date() - new Date(e.clock_in);
            const pay = e.clock_out ? formatCurrency((dur / 3600000) * staffRate) : null;
            const day = new Date(e.clock_in).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
            const autoBadge = e.auto_clocked_out ? '<span class="auto-badge">⚠️ Auto</span>' : '';
            const bBadge = e.branch ? `<span class="branch-badge">${e.branch}</span>` : '';
            return `
        <div class="entry-row">
          <span class="entry-time">${day} — ${formatTime(e.clock_in)} → ${e.clock_out ? formatTime(e.clock_out) : '<span style="color:var(--green);">Active &#9679;</span>'}${autoBadge}${bBadge}</span>
          <span class="entry-duration">${e.clock_out ? formatHours(dur) : '\u23f1\ufe0f Running\u2026'}${pay ? ` <span style="color:var(--green);font-size:11px;margin-left:4px;">${pay}</span>` : ''}</span>
        </div>`;
        }).join('');
    }

    // ── Earnings Summary ────────────────────────────────
    async function renderEarningsSummary(user, company) {
        if (!company) return;
        const now = new Date();
        const rate = (user.hourly_rate != null && Number(user.hourly_rate) > 0)
            ? Number(user.hourly_rate)
            : Number(company.hourly_rate);

        const { data: entries } = await sb
            .from('time_entries')
            .select('*')
            .eq('user_id', user.id)
            .gte('clock_in', startOfMonth(now).toISOString());

        const allEntries = entries || [];

        const todayMs = totalHoursInPeriod(allEntries, user.id, startOfDay(now));
        const weekMs = totalHoursInPeriod(allEntries, user.id, startOfWeek(now));
        const monthMs = totalHoursInPeriod(allEntries, user.id, startOfMonth(now));

        $('#stat-today-earnings').textContent = formatCurrency((todayMs / 3600000) * rate);
        $('#stat-week-earnings').textContent = formatCurrency((weekMs / 3600000) * rate);
        $('#stat-month-earnings').textContent = formatCurrency((monthMs / 3600000) * rate);
        $('#staff-hourly-rate').textContent = formatCurrency(rate) + '/hr';
    }

    window.printStaffMySalaryReport = function () {
        const rpt = window._lastStaffMySalaryReport;
        if (!rpt || !rpt.sessions || rpt.sessions.length === 0) {
            toast('No salary history data to print', 'error');
            return;
        }

        const rowsHtml = rpt.sessions.map(s => `
            <tr>
                <td>${s.date}</td>
                <td>${s.branch}</td>
                <td>${s.clockIn}</td>
                <td>${s.clockOut}</td>
                <td>${s.duration}</td>
                <td style="text-align:right; font-weight:600; color:#16a34a;">${s.pay}</td>
            </tr>`).join('');

        const win = window.open('', '_blank', 'width=780,height=650');
        win.document.write(`<!DOCTYPE html><html><head>
            <meta charset="UTF-8">
            <title>${rpt.companyName} — My Salary Report</title>
            <style>
                * { box-sizing: border-box; margin: 0; padding: 0; }
                body { font-family: Arial, sans-serif; padding: 40px; color: #111; background: #fff; font-size: 13px; }
                .header-flex { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 20px; }
                h1 { font-size: 22px; color: #0f172a; margin-bottom: 4px; }
                .subtitle { font-size: 14px; font-weight: 600; color: #2563eb; }
                .sub-meta { color: #555; font-size: 12px; margin-top: 4px; }
                .summary-box { display: flex; gap: 16px; background: #f8fafc; border: 1px solid #e2e8f0; padding: 14px 20px; border-radius: 8px; margin-bottom: 24px; }
                .summary-item { flex: 1; text-align: center; }
                .summary-val { font-size: 18px; font-weight: 700; color: #0f172a; }
                .summary-val.pay { color: #16a34a; }
                .summary-lbl { font-size: 11px; color: #64748b; text-transform: uppercase; margin-top: 2px; }
                table { width: 100%; border-collapse: collapse; margin-top: 8px; }
                th { background: #0f172a; color: #fff; padding: 10px 12px; text-align: left; font-size: 13px; }
                td { padding: 9px 12px; border-bottom: 1px solid #e5e7eb; }
                tr:last-child td { border-bottom: none; }
                .footer { margin-top: 32px; font-size: 11px; color: #94a3b8; display: flex; justify-content: space-between; border-top: 1px solid #e2e8f0; padding-top: 12px; }
                @media print { .no-print { display: none; } }
            </style>
        </head><body>
            <div class="header-flex">
                <div>
                    <h1>${rpt.companyName}</h1>
                    <div class="subtitle">PERSONAL SALARY REPORT</div>
                    <div class="sub-meta">Staff: <strong>${rpt.userName}</strong> (${rpt.userEmail})</div>
                    <div class="sub-meta">Period: ${rpt.dateFrom} to ${rpt.dateTo}</div>
                </div>
            </div>

            <div class="summary-box">
                <div class="summary-item">
                    <div class="summary-val">${rpt.totalHours}</div>
                    <div class="summary-lbl">Total Hours</div>
                </div>
                <div class="summary-item">
                    <div class="summary-val">${rpt.totalSessions}</div>
                    <div class="summary-lbl">Total Sessions</div>
                </div>
                <div class="summary-item">
                    <div class="summary-val pay">${rpt.totalPay}</div>
                    <div class="summary-lbl">Total Earnings</div>
                </div>
            </div>

            <table>
                <thead><tr>
                    <th>Date</th>
                    <th>Branch</th>
                    <th>Clock In</th>
                    <th>Clock Out</th>
                    <th>Duration</th>
                    <th style="text-align:right;">Pay</th>
                </tr></thead>
                <tbody>${rowsHtml}</tbody>
            </table>

            <div class="footer">
                <span>Generated by StaffSync</span>
                <span>Date: ${new Date().toLocaleString()}</span>
            </div>
            <br class="no-print">
            <button class="no-print" onclick="window.print()" style="padding:10px 24px; background:#0f172a; color:#fff; border:none; border-radius:6px; font-size:14px; cursor:pointer;">🖨️ Print / Save as PDF</button>
            <script>setTimeout(() => window.print(), 600);<\/script>
        </body></html>`);
        win.document.close();
    };

    window.downloadStaffMySalaryJPG = function () {
        const rpt = window._lastStaffMySalaryReport;
        if (!rpt || !rpt.sessions || rpt.sessions.length === 0) {
            toast('No salary history data to download', 'error');
            return;
        }

        generateReportJPG({
            companyName: rpt.companyName,
            docType: 'PERSONAL SALARY REPORT',
            subtitle: 'Period: ' + rpt.dateFrom + ' to ' + rpt.dateTo,
            staffInfo: 'Staff: ' + rpt.userName + ' (' + rpt.userEmail + ')',
            headers: ['Date', 'Branch', 'Clock In', 'Clock Out', 'Duration', 'Pay'],
            colWidths: [170, 170, 160, 160, 180, 180],
            aligns: ['left', 'left', 'center', 'center', 'center', 'right'],
            rows: rpt.sessions.map(s => [s.date, s.branch, s.clockIn, s.clockOut, s.duration, s.pay]),
            totals: [
                { label: 'Total Hours', value: rpt.totalHours, color: '#2563eb' },
                { label: 'Total Sessions', value: rpt.totalSessions, color: '#0f172a' },
                { label: 'Total Earnings', value: rpt.totalPay, color: '#16a34a' }
            ],
            filename: 'My_Salary_Report_' + rpt.userName.replace(/\s+/g, '_')
        });
    };

    // ─────────────────────────────────────────────────────
    // STAFF: VIEW TASKS
    // ─────────────────────────────────────────────────────
    async function renderStaffTasks(company, user) {
        const container = $('#staff-tasks-list');

        // 1. Get all incomplete tasks
        const { data: allTasks, error } = await sb
            .from('tasks')
            .select('*')
            .eq('company_id', company.id)
            .eq('completed', false)
            .order('created_at', { ascending: false });

        if (error) {
            console.error('renderStaffTasks error:', error);
            container.innerHTML = '<p class="empty-state">Error loading tasks</p>';
            return;
        }

        if (!allTasks || allTasks.length === 0) {
            container.innerHTML = '<p class="empty-state">No tasks available right now</p>';
            return;
        }

        // 2. Get all actively PENDING or APPROVED submissions for this company
        const { data: activeSubs } = await sb
            .from('submissions')
            .select('task_id, user_id')
            .eq('company_id', company.id)
            .in('status', ['PENDING', 'APPROVED']);

        // Map: task_id -> user_id who locked it
        const activeTaskMap = {};
        if (activeSubs) {
            activeSubs.forEach(s => activeTaskMap[s.task_id] = s.user_id);
        }

        // 3. Mathematical filter: Hide tasks if they are locked by someone else
        const visibleTasks = allTasks.filter(t => {
            const lockedBy = activeTaskMap[t.id];
            if (!lockedBy) return true; // No one claimed it yet! 🔓
            if (lockedBy === user.id) return true; // Current user claimed it (show submitted status) 📤
            return false; // Someone else claimed it; hide it magically! 🚫
        });

        if (visibleTasks.length === 0) {
            container.innerHTML = '<p class="empty-state">Your team already claimed all the active tasks!</p>';
            return;
        }

        container.innerHTML = visibleTasks.map(t => {
            const alreadySubmitted = (activeTaskMap[t.id] === user.id);
            const actionBtn = alreadySubmitted
                ? '<span class="submission-status pending">📤 Submitted</span>'
                : `<button class="btn btn-submit-proof" onclick="window.openSubmitModal('${t.id}')">📸 Submit Proof</button>`;
            return `
        <div class="task-item">
          <div class="task-info">
            <h4>${t.title}</h4>
            <p>${t.description}</p>
            <span class="task-reward-badge">🎯 ${t.reward_points} points</span>
          </div>
          <div class="task-actions">
            ${actionBtn}
          </div>
        </div>`;
        }).join('');
    }

    // ─────────────────────────────────────────────────────
    // STAFF: SUBMIT PROOF MODAL
    // ─────────────────────────────────────────────────────
    let currentSubmitTaskId = null;
    let currentImageData = null;

    window.openSubmitModal = async function (taskId) {
        const { data: task } = await sb.from('tasks').select('*').eq('id', taskId).single();
        if (!task) return;

        currentSubmitTaskId = taskId;
        currentImageData = null;

        $('#modal-task-name').textContent = task.title;
        $('#modal-task-points').textContent = `🎯 ${task.reward_points} points`;
        $('#proof-note').value = '';
        $('#upload-preview').src = '';
        $('#upload-zone').classList.remove('has-image');
        $('#btn-confirm-submit').disabled = true;
        $('#proof-image-input').value = '';

        $('#modal-submit-proof').classList.add('open');
    };

    function closeSubmitModal() {
        $('#modal-submit-proof').classList.remove('open');
        currentSubmitTaskId = null;
        currentImageData = null;
    }

    $('#btn-close-modal').addEventListener('click', closeSubmitModal);
    $('#btn-cancel-submit').addEventListener('click', closeSubmitModal);
    $('#modal-submit-proof').addEventListener('click', (e) => {
        if (e.target === $('#modal-submit-proof')) closeSubmitModal();
    });

    // Upload zone
    const uploadZone = $('#upload-zone');
    const fileInput = $('#proof-image-input');

    uploadZone.addEventListener('click', () => fileInput.click());
    uploadZone.addEventListener('dragover', (e) => { e.preventDefault(); uploadZone.classList.add('dragover'); });
    uploadZone.addEventListener('dragleave', () => { uploadZone.classList.remove('dragover'); });
    uploadZone.addEventListener('drop', (e) => {
        e.preventDefault();
        uploadZone.classList.remove('dragover');
        const file = e.dataTransfer.files[0];
        if (file && file.type.startsWith('image/')) handleImageFile(file);
    });
    fileInput.addEventListener('change', () => {
        const file = fileInput.files[0];
        if (file) handleImageFile(file);
    });

    function handleImageFile(file) {
        const reader = new FileReader();
        reader.onload = (e) => {
            const img = new Image();
            img.onload = () => {
                const canvas = document.createElement('canvas');
                const maxSize = 400;
                let w = img.width, h = img.height;
                if (w > maxSize || h > maxSize) {
                    if (w > h) { h = Math.round(h * maxSize / w); w = maxSize; }
                    else { w = Math.round(w * maxSize / h); h = maxSize; }
                }
                canvas.width = w;
                canvas.height = h;
                canvas.getContext('2d').drawImage(img, 0, 0, w, h);
                currentImageData = canvas.toDataURL('image/jpeg', 0.6);
                $('#upload-preview').src = currentImageData;
                uploadZone.classList.add('has-image');
                $('#btn-confirm-submit').disabled = false;
            };
            img.src = e.target.result;
        };
        reader.readAsDataURL(file);
    }

    // Confirm submission
    $('#btn-confirm-submit').addEventListener('click', async () => {
        const session = getSession();
        if (!session || !currentSubmitTaskId || !currentImageData) return;

        const { error } = await sb.from('submissions').insert({
            user_id: session.id,
            task_id: currentSubmitTaskId,
            company_id: session.company_id,
            image: currentImageData,
            note: $('#proof-note').value.trim(),
            status: 'PENDING',
        });

        if (error) {
            toast('Submission failed: ' + error.message, 'error');
            return;
        }

        toast('Proof submitted! Waiting for approval 📤');

        // --> TRIGGER NOTIFICATION TO OWNER
        // 1. Get the task title
        const { data: taskObj } = await sb.from('tasks').select('title').eq('id', currentSubmitTaskId).single();

        // 2. Find the owner(s) of this company
        const { data: owners } = await sb
            .from('users')
            .select('id')
            .eq('company_id', session.company_id)
            .eq('role', 'owner');

        if (owners && owners.length > 0 && taskObj) {
            const bNotifs = owners.map(o => ({
                user_id: o.id,
                company_id: session.company_id,
                title: 'Task Submission! 📸',
                message: `${session.name} just submitted proof for: ${taskObj.title}`
            }));
            await sb.from('notifications').insert(bNotifs);
        }

        closeSubmitModal();

        const { data: company } = await sb.from('companies').select('*').eq('id', session.company_id).single();
        await renderStaffTasks(company, session);
        await renderStaffRewards(session);
    });

    // ─────────────────────────────────────────────────────
    // STAFF: REWARDS (Points & Coins)
    // ─────────────────────────────────────────────────────
    async function renderStaffRewards(user) {
        const { data: freshUser } = await sb.from('users').select('total_points').eq('id', user.id).single();
        const points = freshUser ? (freshUser.total_points || 0) : 0;
        const coins = Math.floor(points / 1000);

        $('#stat-total-points').textContent = points.toLocaleString();
        $('#stat-total-coins').textContent = coins;

        // Submissions history
        const container = $('#staff-submissions-list');
        const { data: submissions } = await sb
            .from('submissions')
            .select('*, tasks!inner(title)')
            .eq('user_id', user.id)
            .order('created_at', { ascending: false });

        if (!submissions || submissions.length === 0) {
            container.innerHTML = '<p class="empty-state">No submissions yet — complete a task to earn points!</p>';
            return;
        }

        container.innerHTML = submissions.map(s => {
            const statusClass = s.status.toLowerCase();
            const statusText = s.status === 'PENDING' ? '⏳ Pending'
                : s.status === 'APPROVED' ? '✅ Approved'
                    : '❌ Rejected';
            return `
        <div class="submission-item">
          <img class="submission-thumb" src="${s.image}" alt="Proof">
          <div class="submission-info">
            <h4>${s.tasks.title}</h4>
            <div class="sub-meta">${formatDate(s.created_at)}</div>
            ${s.note ? `<div class="sub-note">"${s.note}"</div>` : ''}
          </div>
          <span class="submission-status ${statusClass}">${statusText}</span>
        </div>`;
        }).join('');
    }

    // ─────────────────────────────────────────────────────
    // SUPER ADMIN
    // ─────────────────────────────────────────────────────
    window.enterSuperAdminDashboard = async function () {
        showView('view-super-admin-dashboard');
        initTabs($('#view-super-admin-dashboard'));
        await renderAdminBusinesses();
        // Profile tab
        const session = getSession();
        if (session) {
            $('#admin-profile-name').textContent = session.name || 'Super Admin';
            $('#admin-profile-email').textContent = session.email || '';
            setAvatarLarge('#admin-profile-avatar-preview', session);
            $('#admin-profile-upload').onchange = (e) => handleProfileUpload(e, session, null, '#admin-profile-avatar-preview');
        }
        $('#btn-admin-profile-logout').onclick = logout;
        $('#btn-admin-switch-account').onclick = logout;
    };

    $('#btn-refresh-admin').addEventListener('click', async () => {
        await renderAdminBusinesses();
        toast('List refreshed');
    });

    let _cachedOwners = [];
    let _cachedCompanyMap = {};

    async function renderAdminBusinesses() {
        const container = $('#admin-businesses-list');

        // Clear search on refresh
        const searchEl = $('#admin-owner-search');
        if (searchEl) searchEl.value = '';

        // Fetch all users with role 'owner'
        const { data: owners, error } = await sb
            .from('users')
            .select('*')
            .eq('role', 'owner')
            .order('created_at', { ascending: false });

        if (error) {
            console.error(error);
            container.innerHTML = '<p class="empty-state">Error loading owners</p>';
            return;
        }

        if (!owners || owners.length === 0) {
            container.innerHTML = '<p class="empty-state">No businesses registered yet.</p>';
            return;
        }

        const companyIds = owners.map(o => o.company_id).filter(id => id);
        let companyMap = {};
        if (companyIds.length > 0) {
            const { data: companies } = await sb.from('companies').select('*').in('id', companyIds);
            if (companies) companies.forEach(c => companyMap[c.id] = c);
        }

        // Cache for filtering
        _cachedOwners = owners;
        _cachedCompanyMap = companyMap;

        renderOwnerCards(owners, companyMap);
    }

    function renderOwnerCards(owners, companyMap) {
        const container = $('#admin-businesses-list');

        if (!owners || owners.length === 0) {
            container.innerHTML = '<p class="empty-state">No results found.</p>';
            return;
        }

        container.innerHTML = owners.map(o => {
            const comp = companyMap[o.company_id] || { name: 'Unknown', code: 'N/A' };
            const statusBadge = o.owner_approved ? '<span class="status-badge approved">✅ Approved</span>' : '<span class="status-badge pending">🚫 Blocked / Pending</span>';
            return `
      <div class="staff-card card glass">
        <div class="staff-info" onclick="window.viewBusinessStaff('${o.company_id}', '${comp.name.replace(/'/g, "\\'")}')" style="cursor:pointer; position:relative; padding-bottom:8px; border-bottom:1px solid rgba(255,255,255,0.05); margin-bottom:8px;" title="View Registered Staff">
          <div class="avatar">
            ${o.profile_image ? `<img src="${o.profile_image}" style="width:100%;height:100%;object-fit:cover;border-radius:50%;">` : o.name.charAt(0).toUpperCase()}
          </div>
          <div>
            <h3>${o.name}</h3>
            <p>${o.email}</p>
          </div>
        </div>
        <div style="margin: 8px 0; display:flex; flex-direction:column; gap:4px;">
          <span class="code-badge">🏢 ${comp.name}</span>
          <span class="code-badge" style="background:rgba(67, 97, 238, 0.15); color:var(--blue);">🆔 ${comp.code || 'N/A'}</span>
          ${statusBadge}
        </div>
        <div class="staff-actions" style="margin-top:auto;">
          ${!o.owner_approved
                    ? `<button class="btn btn-primary" style="flex:1" onclick="window.toggleOwnerStatus('${o.id}', true)">✅ Approve</button>
               <button class="btn btn-outline" style="flex:1; border-color:var(--red); color:var(--red);" onclick="window.rejectOwner('${o.id}', '${o.company_id}')">🗑️ Delete</button>`
                    : `<button class="btn btn-outline" style="flex:1; border-color:var(--yellow); color:var(--yellow);" onclick="window.toggleOwnerStatus('${o.id}', false)">🚫 Block</button>`
                }
        </div>
      </div>
      `;
        }).join('');
    }

    window.filterAdminOwners = function (query) {
        const q = query.trim().toLowerCase();
        if (!q) {
            renderOwnerCards(_cachedOwners, _cachedCompanyMap);
            return;
        }
        const filtered = _cachedOwners.filter(o => {
            const comp = _cachedCompanyMap[o.company_id] || {};
            return (
                o.name.toLowerCase().includes(q) ||
                o.email.toLowerCase().includes(q) ||
                (comp.name && comp.name.toLowerCase().includes(q)) ||
                (comp.code && comp.code.toLowerCase().includes(q))
            );
        });
        renderOwnerCards(filtered, _cachedCompanyMap);
    };

    // Attach search listener in JS (not inline HTML) so it fires after app.js initialises
    const adminSearchEl = $('#admin-owner-search');
    if (adminSearchEl) {
        adminSearchEl.addEventListener('input', (e) => {
            window.filterAdminOwners(e.target.value);
        });
    }

    // Previews any base64 image string full screen in existing modal
    window.previewImageModal = function (base64Src, title) {
        if (!base64Src) return;
        $('#viewer-image').src = base64Src;
        const notesEl = $('#viewer-notes');
        if (notesEl) notesEl.innerHTML = `<strong>${title}</strong>`;
        $('#modal-image-viewer').classList.add('open');
    };

    window.toggleOwnerStatus = async function (ownerId, isApproved) {
        await sb.from('users').update({ owner_approved: isApproved }).eq('id', ownerId);
        toast(isApproved ? 'Business unlocked! ✅' : 'Business blocked! 🚫');
        await renderAdminBusinesses();
    };

    window.viewBusinessStaff = async function (companyId, companyName) {
        if (!companyId) {
            toast('No company assigned to this owner yet.', 'error');
            return;
        }

        $('#modal-admin-staff-company-name').textContent = `🏢 ${companyName} - Staff List`;
        const listContainer = $('#modal-admin-staff-list');
        listContainer.innerHTML = '<p style="text-align:center; padding: 20px;">Fetching staff...</p>';
        $('#modal-admin-staff-view').classList.add('open');

        const { data: staffProfiles, error } = await sb
            .from('users')
            .select('*')
            .eq('company_id', companyId)
            .eq('role', 'staff')
            .order('created_at', { ascending: false });

        if (error || !staffProfiles) {
            listContainer.innerHTML = '<p class="empty-state">Error tracking down team directory.</p>';
            return;
        }

        if (staffProfiles.length === 0) {
            listContainer.innerHTML = '<p class="empty-state">No staff members have registered using this Business ID yet.</p>';
            return;
        }

        listContainer.innerHTML = staffProfiles.map(s => {
            return `
            <div class="staff-card card glass" style="display:flex; flex-direction:row; align-items:center; gap:16px;">
                <div class="avatar" style="width:40px; height:40px; font-size:16px;">
                    ${s.profile_image ? `<img src="${s.profile_image}" style="width:100%;height:100%;object-fit:cover;border-radius:50%;">` : s.name.charAt(0).toUpperCase()}
                </div>
                <div style="flex:1;">
                    <h3 style="font-size:16px; margin:0 0 4px 0;">${s.name}</h3>
                    <p style="font-size:12px; margin:0; opacity:0.8;">${s.email}</p>
                </div>
                <span class="status-badge" style="background:rgba(255,255,255,0.05); color:white;">STAFF</span>
            </div>
            `;
        }).join('');
    };

    $('#btn-close-admin-staff-modal').addEventListener('click', () => {
        $('#modal-admin-staff-view').classList.remove('open');
    });

    $('#modal-admin-staff-view').addEventListener('click', (e) => {
        if (e.target === $('#modal-admin-staff-view')) {
            $('#modal-admin-staff-view').classList.remove('open');
        }
    });

    window.rejectOwner = async function (ownerId, companyId) {
        const confirmation = confirm("Are you sure? This will delete their business profile permanently.");
        if (!confirmation) return;

        // Unlink user
        await sb.from('users').update({
            role: null,
            company_id: null,
            status: null,
            owner_approved: false
        }).eq('id', ownerId);

        // Delete company
        if (companyId) {
            await sb.from('companies').delete().eq('id', companyId);
        }

        toast('Business deleted. 🗑️');
        await renderAdminBusinesses();
    };

    // ─────────────────────────────────────────────────────
    // GLOBAL NOTIFICATIONS
    // ─────────────────────────────────────────────────────
    let previousUnreadCount = 0;
    let _lastNativeNotifTime = null; // prevent duplicate native popups

    async function renderNotifications() {
        const session = getSession();
        if (!session || !session.id) return;

        // Auto-purge any old read notifications from Supabase database
        await sb.from('notifications').delete().eq('user_id', session.id).eq('is_read', true);

        // Fetch only active unread notifications
        const { data: notifs } = await sb
            .from('notifications')
            .select('*')
            .eq('user_id', session.id)
            .eq('is_read', false)
            .order('created_at', { ascending: false })
            .limit(20);

        const ownerBadge = $('#owner-notif-badge');
        const staffBadge = $('#staff-notif-badge');
        const ownerList = $('#owner-notif-list');
        const staffList = $('#staff-notif-list');

        if (!notifs || notifs.length === 0) {
            if (ownerBadge) ownerBadge.style.display = 'none';
            if (staffBadge) staffBadge.style.display = 'none';
            const emptyHTML = '<p class="empty-state">No notifications. You\'re all caught up!</p>';
            if (ownerList) ownerList.innerHTML = emptyHTML;
            if (staffList) staffList.innerHTML = emptyHTML;
            return;
        }

        const unreadNotifs = notifs.filter(n => !n.is_read);
        const unreadCount = unreadNotifs.length;

        // ── Native OS notification when tab is hidden / not focused ──
        if (unreadCount > previousUnreadCount && document.hidden) {
            // Find truly new ones (newer than last time we showed a native notif)
            const cutoff = _lastNativeNotifTime
                ? new Date(_lastNativeNotifTime)
                : new Date(Date.now() - 60000); // fallback: last 60s

            const brandNew = unreadNotifs.filter(n => new Date(n.created_at) > cutoff);
            brandNew.slice(0, 3).forEach((n, i) => {
                setTimeout(() => {
                    fireNativeNotification(
                        n.title || 'SmartStaffs',
                        n.message || 'You have a new notification.',
                        `staffsync-${n.id}`
                    );
                }, i * 500);
            });
            if (brandNew.length > 0) _lastNativeNotifTime = brandNew[0].created_at;
        }

        // ── Update last-seen timestamp in localStorage so SW can use it ──
        if (notifs.length > 0) {
            try { localStorage.setItem('ss_notif_last_seen', notifs[0].created_at); } catch (e) {}
        }

        // Play sound if unread count goes UP
        if (unreadCount > previousUnreadCount) {
            const audio = $('#notification-sound');
            if (audio) {
                audio.play().catch(e => console.log('Audio blocked by browser:', e));
            }
        }
        previousUnreadCount = unreadCount;

        const badgeText = unreadCount > 9 ? '9+' : unreadCount;
        if (unreadCount > 0) {
            if (ownerBadge) { ownerBadge.style.display = 'inline-block'; ownerBadge.textContent = badgeText; }
            if (staffBadge) { staffBadge.style.display = 'inline-block'; staffBadge.textContent = badgeText; }
        } else {
            if (ownerBadge) ownerBadge.style.display = 'none';
            if (staffBadge) staffBadge.style.display = 'none';
        }

        const html = notifs.map(n => `
      <div class="card glass ${!n.is_read ? 'unread-glow' : ''}" style="position:relative; cursor:pointer;" onclick="window.deleteNotification('${n.id}')" title="Click to dismiss notification">
        <div style="display:flex; justify-content:space-between; align-items:flex-start;">
          <h4 style="margin:0; padding-right:80px;">${n.title}</h4>
          <button class="btn btn-sm btn-outline" style="position:absolute; top:12px; right:12px; border-color:rgba(239,68,68,0.3); color:var(--red); padding:3px 8px; font-size:11px; display:flex; align-items:center; gap:4px;" onclick="event.stopPropagation(); window.deleteNotification('${n.id}')" title="Delete notification">
            🗑️ Delete
          </button>
        </div>
        <p style="margin-top:6px;">${n.message}</p>
        <span style="display:block; font-size:10px; color:var(--text-secondary); margin-top:6px; opacity:0.7;">
          ${new Date(n.created_at).toLocaleString()}
        </span>
      </div>
    `).join('');

        if (ownerList) ownerList.innerHTML = html;
        if (staffList) staffList.innerHTML = html;
    }

    window.deleteNotification = async function(notifId) {
        const { error } = await sb.from('notifications').delete().eq('id', notifId);
        if (error) {
            console.error('Error deleting notification:', error);
            toast('Failed to delete notification', 'error');
            return;
        }
        toast('Notification deleted 🗑️');
        renderNotifications();
    };

    async function markAllAsRead() {
        const session = getSession();
        if (!session) return;
        // Delete all notifications for this user upon clicking Delete All Notifications
        const { error } = await sb.from('notifications').delete().eq('user_id', session.id);
        if (error) {
            console.error('Error deleting notifications:', error);
            toast('Failed to delete notifications', 'error');
            return;
        }
        toast('All notifications deleted 🗑️');
        renderNotifications();
    }

    if ($('#btn-read-all-notifs-owner')) $('#btn-read-all-notifs-owner').addEventListener('click', markAllAsRead);
    if ($('#btn-read-all-notifs-staff')) $('#btn-read-all-notifs-staff').addEventListener('click', markAllAsRead);

    // Periodically check for new notifications every 30 seconds
    setInterval(renderNotifications, 30000);

    // ─── Notification Permission Banner ──────────────────
    function updateNotifBanners() {
        const perm = ('Notification' in window) ? Notification.permission : 'denied';
        const banners = ['#owner-notif-permission-banner', '#staff-notif-permission-banner'];
        banners.forEach(sel => {
            const el = $(sel);
            if (!el) return;
            // Show banner only if permission not yet granted
            el.style.display = (perm !== 'granted') ? 'flex' : 'none';
        });
    }

    // Wire up "Allow" buttons
    async function handleEnableNotifs() {
        const session = getSession();
        if (session) await setupPushNotifications(session);
        updateNotifBanners();
        if (Notification.permission === 'granted') {
            toast('✅ Background notifications enabled!');
        } else if (Notification.permission === 'denied') {
            toast('🚫 Notifications blocked. Please enable in browser settings.', 'error');
        }
    }

    // Wire up "Test" buttons — fires an immediate native popup
    function handleTestNotif() {
        if (Notification.permission !== 'granted') {
            toast('Please allow notifications first.', 'error');
            return;
        }
        fireNativeNotification(
            '🔔 SmartStaffs Test',
            'Background notifications are working! You will get these even when the app is closed.',
            'staffsync-test'
        );
        toast('Test notification sent!');
    }

    ['#btn-enable-notifs-owner', '#btn-enable-notifs-staff'].forEach(sel => {
        const el = $(sel);
        if (el) el.addEventListener('click', handleEnableNotifs);
    });
    ['#btn-test-notif-owner', '#btn-test-notif-staff'].forEach(sel => {
        const el = $(sel);
        if (el) el.addEventListener('click', handleTestNotif);
    });

    // Show/hide banners based on current permission
    updateNotifBanners();

    // ─────────────────────────────────────────────────────
    // OWNER: NOTIFY CLOCK EVENT (in-app notification)
    // ─────────────────────────────────────────────────────
    async function notifyOwnerClockEvent(session, actionType, branch, timeIso) {
        try {
            const { data: company } = await sb
                .from('companies')
                .select('owner_id, name')
                .eq('id', session.company_id)
                .single();
            if (!company || !company.owner_id) return;

            const emoji = actionType === 'in' ? '🟢' : '🔴';
            const actionLabel = actionType === 'in' ? 'Clocked In' : 'Clocked Out';
            const timeStr = new Date(timeIso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
            const branchText = branch ? ` at ${branch}` : '';

            await sb.from('notifications').insert({
                user_id: company.owner_id,
                company_id: session.company_id,
                title: `${emoji} ${session.name} ${actionLabel}`,
                message: `${session.name} clocked ${actionType === 'in' ? 'in' : 'out'}${branchText} at ${timeStr}`
            });
        } catch (err) {
            console.error('[notifyOwnerClockEvent]', err);
        }
    }

    // ─────────────────────────────────────────────────────
    // OWNER: ACTIVE STAFFS LIVE VIEW
    // ─────────────────────────────────────────────────────
    async function renderActiveStaffs(company) {
        const container = $('#active-staffs-container');
        if (!container) return;

        const { data: activeEntries, error } = await sb
            .from('time_entries')
            .select('*, users!inner(id, name, profile_image)')
            .eq('company_id', company.id)
            .is('clock_out', null)
            .order('clock_in', { ascending: true });

        // Update last-refresh timestamp
        const lastUpdatedEl = $('#active-staffs-last-updated');
        if (lastUpdatedEl) {
            const now = new Date();
            lastUpdatedEl.textContent = `Last updated: ${now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })} · Auto-refreshes every 60s`;
        }

        if (error || !activeEntries || activeEntries.length === 0) {
            container.innerHTML = `
                <div style="text-align:center; padding:48px 20px;">
                    <div style="font-size:60px; margin-bottom:16px;">&#x1F634;</div>
                    <p style="color:var(--text-secondary); font-size:16px; font-weight:500; margin:0;">No staff currently clocked in</p>
                    <p style="color:var(--text-muted); font-size:13px; margin-top:8px;">Staff will appear here when they clock in</p>
                </div>`;
            return;
        }

        // Group by branch
        const branchGroups = {};
        activeEntries.forEach(entry => {
            const branchKey = entry.branch || 'Unassigned';
            if (!branchGroups[branchKey]) branchGroups[branchKey] = [];
            branchGroups[branchKey].push(entry);
        });

        const totalActive = activeEntries.length;
        let html = `<div class="active-staffs-summary">
            <span class="active-count-badge"><span class="pulse-dot"></span> ${totalActive} staff active now</span>
        </div>`;

        Object.entries(branchGroups).forEach(([branch, entries]) => {
            html += `
            <div class="active-branch-group">
                <div class="active-branch-header">
                    <span style="font-size:18px;">${branch === 'Unassigned' ? '📍' : '🏢'}</span>
                    <h4 style="margin:0; font-size:15px; font-weight:600;">${branch}</h4>
                    <span class="active-branch-count">${entries.length} active</span>
                </div>
                <div class="active-staff-cards">
                    ${entries.map(entry => {
                        const user = entry.users;
                        const avatar = user.profile_image
                            ? `<img src="${user.profile_image}" style="width:100%;height:100%;object-fit:cover;border-radius:50%;">`
                            : user.name.charAt(0).toUpperCase();
                        const elapsed = Date.now() - new Date(entry.clock_in).getTime();
                        const hours = Math.floor(elapsed / 3600000);
                        const mins = Math.floor((elapsed % 3600000) / 60000);
                        const elapsedStr = hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
                        const clockInTime = new Date(entry.clock_in).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
                        return `
                    <div class="active-staff-card glass">
                        <div class="active-staff-avatar">${avatar}</div>
                        <div class="active-staff-info">
                            <div class="active-staff-name">${user.name}</div>
                            <div class="active-staff-since">Since ${clockInTime} · ${elapsedStr}</div>
                        </div>
                        <span class="pulse-dot" style="flex-shrink:0;"></span>
                    </div>`;
                    }).join('')}
                </div>
            </div>`;
        });

        container.innerHTML = html;
    }

    // ─────────────────────────────────────────────────────
    // OWNER: DELETE STAFF
    // ─────────────────────────────────────────────────────
    window.deleteStaff = async function (userId, requestId) {
        if (!confirm('Remove this staff member? They will need to send a new join request to rejoin.')) return;

        // Delete join request record
        await sb.from('join_requests').delete().eq('id', requestId);

        // Unlink user from company
        await sb.from('users').update({
            role: null,
            company_id: null,
            status: null
        }).eq('id', userId);

        toast('Staff member removed ✅');
        const session = getSession();
        const { data: company } = await sb.from('companies').select('*').eq('id', session.company_id).single();
        if (company) {
            await renderStaffList(company);
            await renderActiveStaffs(company);
        }
    };

    // ─────────────────────────────────────────────────────
    // INIT
    // ─────────────────────────────────────────────────────
    async function init() {
        const session = getSession();
        if (session && session.id) {
            const { data: freshUser } = await sb.from('users').select('*').eq('id', session.id).maybeSingle();
            if (freshUser) {
                setSession(freshUser);
                await routeAfterLogin(freshUser);
                // Set up background push notifications after routing in
                setupPushNotifications(freshUser);
                return;
            }
        }
        showView('view-login');
    }

    // ─────────────────────────────────────────────────────
    // CONTACTLESS CLOCK IN / OUT HUB: QR & NFC (Owner)
    // ─────────────────────────────────────────────────────
    async function renderOwnerQRAndNFC(company) {
        const qrContainer = $('#qr-codes-container');
        const nfcContainer = $('#nfc-tags-container');
        if (!qrContainer && !nfcContainer) return;

        if (qrContainer) qrContainer.innerHTML = '';
        if (nfcContainer) nfcContainer.innerHTML = '';

        const BASE_URL = window.location.origin + window.location.pathname;
        const branches = (company.branches && company.branches.length > 0)
            ? company.branches
            : ['Main'];   // If no branches, generate one for the main branch

        branches.forEach(branch => {
            const encodedCid = encodeURIComponent(company.id);
            const encodedBranch = encodeURIComponent(branch);
            const qrData = `${BASE_URL}?qr=1&cid=${encodedCid}&b=${encodedBranch}`;
            const nfcUrl = `${BASE_URL}?nfc=1&cid=${encodedCid}&b=${encodedBranch}`;

            // 1. NFC Tag Card
            if (nfcContainer) {
                const nfcCard = document.createElement('div');
                nfcCard.className = 'nfc-branch-card';
                nfcCard.innerHTML = `
                    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
                        <div>
                            <h4 style="margin:0; font-size:15px; color:#f8f6f0;">${branch === 'Main' ? '🏢 Main Branch' : '📍 ' + branch}</h4>
                            <span style="font-size:11px; color:var(--text-muted);">${company.name}</span>
                        </div>
                        <span class="badge" style="background:rgba(56,189,248,0.15); color:#38bdf8; border:1px solid rgba(56,189,248,0.3); font-size:11px;">📡 NFC Ready</span>
                    </div>

                    <div class="nfc-url-box">
                        <span style="font-size:14px;">🔗</span>
                        <input type="text" class="nfc-url-input" value="${nfcUrl}" readonly id="nfc-input-${branch.replace(/\s+/g, '_')}">
                    </div>

                    <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:2px;">
                        <button type="button" class="btn btn-sm btn-primary" onclick="window.copyNFCLink('${nfcUrl.replace(/'/g, "\\'")}')" style="flex:1; min-width:140px;">
                            📋 Copy NFC Link
                        </button>
                        <button type="button" class="btn btn-sm btn-outline" onclick="window.writeNFCTag('${nfcUrl.replace(/'/g, "\\'")}', '${branch.replace(/'/g, "\\'")}')" style="flex:1; min-width:140px; border-color:rgba(56,189,248,0.4); color:#38bdf8;">
                            ✍️ Write to Tag
                        </button>
                        <button type="button" class="btn btn-sm btn-outline" onclick="window.testNFCTap('${nfcUrl.replace(/'/g, "\\'")}')" style="min-width:100px;">
                            ⚡ Test Tap
                        </button>
                    </div>
                `;
                nfcContainer.appendChild(nfcCard);
            }

            // 2. QR Code Card
            if (qrContainer) {
                const qrCard = document.createElement('div');
                qrCard.className = 'card glass';
                qrCard.style.cssText = 'padding:20px; text-align:center; min-width:200px; flex:1; max-width:280px;';
                qrCard.innerHTML = `
                    <h4 style="margin-bottom:4px;">${branch === 'Main' ? '🏢 Main' : '📍 ' + branch}</h4>
                    <p style="color:var(--text-secondary); font-size:11px; margin-bottom:12px;">${company.name}</p>
                    <div id="qr-${branch.replace(/\s+/g, '_')}" style="background:white; padding:10px; border-radius:8px; display:inline-block;"></div>
                    <p style="color:var(--text-muted); font-size:10px; margin-top:8px; word-break:break-all;">${company.code || ''}</p>
                    <button class="btn btn-outline" onclick="window.printQR('${branch.replace(/'/g, "\\'")}', '${company.name.replace(/'/g, "\\'")}', '${qrData.replace(/'/g, "\\'")}' )" style="margin-top:12px; width:100%; font-size:12px;">🖨️ Print QR</button>
                `;
                qrContainer.appendChild(qrCard);

                // Generate QR
                const qrEl = qrCard.querySelector(`#qr-${branch.replace(/\s+/g, '_')}`);
                if (qrEl && window.QRCode) {
                    new window.QRCode(qrEl, {
                        text: qrData,
                        width: 160,
                        height: 160,
                        colorDark: '#0f172a',
                        colorLight: '#ffffff',
                        correctLevel: window.QRCode.CorrectLevel.H
                    });
                }
            }
        });
    }

    // Backward compatibility alias
    async function renderOwnerQRCodes(company) {
        await renderOwnerQRAndNFC(company);
    }

    // Copy NFC Link
    window.copyNFCLink = async function (url) {
        try {
            await navigator.clipboard.writeText(url);
            if (navigator.vibrate) navigator.vibrate(50);
            toast('✅ NFC Link copied to clipboard! Ready to write to NFC tag.');
        } catch (e) {
            const temp = document.createElement('input');
            temp.value = url;
            document.body.appendChild(temp);
            temp.select();
            document.execCommand('copy');
            document.body.removeChild(temp);
            toast('✅ NFC Link copied!');
        }
    };

    // Test NFC Tap
    window.testNFCTap = async function (url) {
        toast('📡 Simulating NFC tap…');
        setTimeout(() => handleClockAction(url, 'nfc'), 400);
    };

    // Write to Physical NFC Tag (using Web NFC NDEFReader if available)
    window.writeNFCTag = async function (nfcUrl, branchName) {
        if (!('NDEFReader' in window)) {
            // Web NFC is not available (e.g. desktop, iOS Safari, etc.)
            // Open the setup guide to show 3-step setup via free NFC Tools app
            openNFCGuideModal();
            toast('ℹ️ Follow the guide to write this link via free NFC Tools app or Chrome on Android', 'info');
            return;
        }

        const modal = $('#modal-nfc-write');
        const branchEl = $('#nfc-write-branch-name');
        const statusEl = $('#nfc-write-status-text');

        if (branchEl) branchEl.textContent = branchName;
        if (statusEl) statusEl.textContent = 'Hold NFC tag to the back of this phone…';
        if (modal) modal.style.display = 'flex';

        try {
            const ndef = new window.NDEFReader();
            await ndef.write({
                records: [
                    { recordType: 'url', data: nfcUrl }
                ]
            });
            if (modal) modal.style.display = 'none';
            if (navigator.vibrate) navigator.vibrate([100, 50, 100]);
            toast(`🎉 NFC Tag successfully programmed for branch: ${branchName}!`);
        } catch (err) {
            if (statusEl) statusEl.textContent = '⚠️ ' + (err.message || 'Write failed');
            console.error('NFC write error:', err);
            setTimeout(() => {
                if (modal) modal.style.display = 'none';
            }, 3000);
            toast('⚠️ Failed to write to NFC tag: ' + (err.message || 'Error'), 'error');
        }
    };

    // Print QR
    window.printQR = function (branch, companyName, qrData) {
        const win = window.open('', '_blank', 'width=400,height=500');
        win.document.write(`
            <!DOCTYPE html><html><head>
            <title>${companyName} — ${branch} QR</title>
            <style>
                body { font-family: Arial, sans-serif; text-align:center; padding:40px; background:#fff; }
                h2 { margin-bottom:4px; }
                p { color:#666; font-size:13px; margin-bottom:20px; }
                #print-qr { display:inline-block; }
                @media print { button { display:none; } }
            </style>
            </head><body>
            <h2>${companyName}</h2>
            <p>Branch: <strong>${branch}</strong></p>
            <div id="print-qr"></div>
            <p style="margin-top:16px; font-size:11px; color:#999;">Scan to Clock In / Out</p>
            <br><button onclick="window.print()">🖨️ Print</button>
            <script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"><\/script>
            <script>
                new QRCode(document.getElementById('print-qr'), {
                    text: '${qrData}',
                    width: 220, height: 220,
                    colorDark:'#000000', colorLight:'#ffffff',
                    correctLevel: QRCode.CorrectLevel.H
                });
                setTimeout(() => window.print(), 800);
            <\/script>
            </body></html>
        `);
        win.document.close();
    };

    // ─────────────────────────────────────────────────────
    // NFC SCANNER & TAP LISTENER (Staff)
    // ─────────────────────────────────────────────────────
    let _activeNdef = null;
    let _ndefController = null;

    async function openNFCScanner() {
        if (!('NDEFReader' in window)) {
            // Web NFC is not exposed by this browser (e.g. iOS Safari)
            // On iPhone, NFC background tag reading works natively without Web NFC!
            openNFCGuideModal();
            toast('💡 iOS handles NFC tags automatically—just touch your phone to the physical tag!', 'info');
            return;
        }

        const modal = $('#modal-nfc-scanner');
        if (modal) modal.style.display = 'flex';
        const statusEl = $('#nfc-scan-status-text');
        if (statusEl) statusEl.textContent = 'Hold top or back of phone against NFC tag…';

        try {
            if (_ndefController) {
                try { _ndefController.abort(); } catch (e) {}
            }
            _ndefController = new AbortController();
            const ndef = new window.NDEFReader();
            _activeNdef = ndef;

            await ndef.scan({ signal: _ndefController.signal });

            ndef.onreading = async (event) => {
                if (modal) modal.style.display = 'none';
                if (_ndefController) {
                    try { _ndefController.abort(); } catch (e) {}
                }

                let targetUrl = '';
                for (const record of event.message.records) {
                    if (record.recordType === 'url') {
                        const decoder = new TextDecoder();
                        targetUrl = decoder.decode(record.data);
                        break;
                    } else if (record.recordType === 'text') {
                        const decoder = new TextDecoder();
                        targetUrl = decoder.decode(record.data);
                        break;
                    }
                }

                if (targetUrl) {
                    await handleClockAction(targetUrl, 'nfc');
                } else {
                    toast('⚠️ NFC tag did not contain a valid URL', 'error');
                }
            };

            ndef.onreadingerror = () => {
                if (statusEl) statusEl.textContent = '⚠️ Tag read error. Please hold closer.';
            };
        } catch (err) {
            console.error('NFC scan initialization error:', err);
            if (statusEl) statusEl.textContent = '⚠️ ' + (err.message || 'NFC unavailable');
            setTimeout(() => {
                if (modal) modal.style.display = 'none';
            }, 2500);
            toast('⚠️ NFC Scan Error: ' + (err.message || 'Device NFC unavailable'), 'error');
        }
    }

    function closeNFCScanner() {
        const modal = $('#modal-nfc-scanner');
        if (modal) modal.style.display = 'none';
        if (_ndefController) {
            try { _ndefController.abort(); } catch (e) {}
            _ndefController = null;
        }
    }

    function openNFCGuideModal() {
        const modal = $('#modal-nfc-guide');
        if (modal) modal.style.display = 'flex';
    }

    function closeNFCGuideModal() {
        const modal = $('#modal-nfc-guide');
        if (modal) modal.style.display = 'none';
    }

    // Attach NFC modal buttons
    const btnTapNFC = $('#btn-tap-nfc');
    if (btnTapNFC) btnTapNFC.addEventListener('click', openNFCScanner);

    const btnCloseNFCScan = $('#btn-close-nfc-scanner');
    if (btnCloseNFCScan) btnCloseNFCScan.addEventListener('click', closeNFCScanner);

    const btnCloseNFCWrite = $('#btn-close-nfc-write');
    if (btnCloseNFCWrite) btnCloseNFCWrite.addEventListener('click', () => {
        const modal = $('#modal-nfc-write');
        if (modal) modal.style.display = 'none';
    });

    const btnOpenNFCGuide = $('#btn-open-nfc-guide');
    if (btnOpenNFCGuide) btnOpenNFCGuide.addEventListener('click', openNFCGuideModal);

    const btnCloseNFCGuide = $('#btn-close-nfc-guide');
    if (btnCloseNFCGuide) btnCloseNFCGuide.addEventListener('click', closeNFCGuideModal);

    const btnCloseNFCGuideBtn = $('#btn-close-nfc-guide-btn');
    if (btnCloseNFCGuideBtn) btnCloseNFCGuideBtn.addEventListener('click', closeNFCGuideModal);

    // ─────────────────────────────────────────────────────
    // QR CODE SCANNER (Staff)
    // ─────────────────────────────────────────────────────
    let _qrScanner = null;

    function openQRScanner() {
        const modal = $('#modal-qr-scanner');
        modal.style.display = 'flex';
        const statusEl = $('#qr-scan-status');
        statusEl.textContent = 'Initialising camera…';

        if (_qrScanner) {
            try { _qrScanner.clear(); } catch (e) { }
            _qrScanner = null;
        }

        _qrScanner = new Html5Qrcode('qr-reader');
        _qrScanner.start(
            { facingMode: 'environment' },
            { fps: 10, qrbox: { width: 230, height: 230 } },
            async (decodedText) => {
                // Stop scanning immediately
                try { await _qrScanner.stop(); } catch (e) { }
                modal.style.display = 'none';
                statusEl.textContent = '';
                await handleClockAction(decodedText, 'qr');
            },
            (err) => { /* scanning in progress */ }
        ).then(() => {
            statusEl.textContent = 'Camera ready — aim at QR code';
        }).catch(err => {
            statusEl.textContent = '⚠️ Camera access denied. Please allow camera.';
            console.error('QR scanner error:', err);
        });
    }

    function closeQRScanner() {
        const modal = $('#modal-qr-scanner');
        modal.style.display = 'none';
        if (_qrScanner) {
            try { _qrScanner.stop().catch(() => { }); } catch (e) { }
            _qrScanner = null;
        }
    }

    // ─────────────────────────────────────────────────────
    // UNIFIED CLOCK ACTION: NFC & QR
    // ─────────────────────────────────────────────────────
    async function handleClockAction(targetText, source = 'nfc') {
        let cid, branch;
        try {
            const url = new URL(targetText);
            cid = url.searchParams.get('cid');
            branch = url.searchParams.get('b');
            if (url.searchParams.get('qr') === '1') source = 'qr';
            if (url.searchParams.get('nfc') === '1') source = 'nfc';
        } catch (e) {
            // Not a full URL - try parsing query string directly
            try {
                const params = new URLSearchParams(targetText.includes('?') ? targetText.split('?')[1] : targetText);
                cid = params.get('cid');
                branch = params.get('b');
                if (params.get('qr') === '1') source = 'qr';
                if (params.get('nfc') === '1') source = 'nfc';
            } catch (err2) {
                toast(`Invalid ${source.toUpperCase()} code`, 'error');
                return;
            }
        }

        if (!cid) { toast(`Invalid ${source.toUpperCase()} tag`, 'error'); return; }

        const session = getSession();
        if (!session) {
            // Save pending action and prompt sign in
            sessionStorage.setItem('pending_clock_cid', cid);
            sessionStorage.setItem('pending_clock_branch', branch || '');
            sessionStorage.setItem('pending_clock_method', source);
            showClockPendingBanner(branch, source);
            showView('view-login');
            toast(`📡 ${source.toUpperCase()} detected! Please sign in to confirm clock in/out.`, 'info');
            return;
        }

        // Verify staff belongs to this company
        if (session.company_id !== cid) {
            toast(`⚠️ This ${source.toUpperCase()} tag belongs to a different company`, 'error');
            return;
        }

        // Play haptic feedback
        if (navigator.vibrate) {
            navigator.vibrate([100, 50, 100]);
        }

        // Play pleasant notification audio
        const soundEl = document.getElementById('notification-sound');
        if (soundEl) {
            soundEl.currentTime = 0;
            soundEl.play().catch(() => {});
        }

        // Check for active entry
        const { data: active } = await sb
            .from('time_entries')
            .select('*')
            .eq('user_id', session.id)
            .is('clock_out', null)
            .maybeSingle();

        const methodBadge = source.toUpperCase() === 'NFC' ? '📡 NFC' : '📷 QR';

        if (active) {
            // Clock OUT
            const clockOut = new Date().toISOString();
            await sb.from('time_entries').update({ clock_out: clockOut }).eq('id', active.id);
            clearInterval(elapsedInterval);
            currentActiveEntry = null;
            setClockedInState(false);
            toast(`🔴 Clocked out from ${branch || active.branch || 'branch'} (${methodBadge})!`);

            // Send email + in-app notification to company owner
            sendClockNotificationEmail(session.id, session.company_id, 'out', active.branch || branch, clockOut, source);
            notifyOwnerClockEvent(session, 'out', active.branch || branch, clockOut, source);
        } else {
            // Clock IN
            const { data: entry, error } = await sb.from('time_entries').insert({
                user_id: session.id,
                company_id: session.company_id,
                clock_in: new Date().toISOString(),
                clock_out: null,
                auto_clocked_out: false,
                branch: branch || null
            }).select().single();

            if (error) { toast('Clock in failed: ' + error.message, 'error'); return; }
            currentActiveEntry = entry;
            setClockedInState(true);
            startElapsedTimer(new Date(entry.clock_in));
            toast(`🟢 Clocked in at ${branch || 'branch'} (${methodBadge})!`);

            // Send email + in-app notification to company owner
            sendClockNotificationEmail(session.id, session.company_id, 'in', branch || null, entry.clock_in, source);
            notifyOwnerClockEvent(session, 'in', branch || null, entry.clock_in, source);
        }

        const { data: company } = await sb.from('companies').select('*').eq('id', session.company_id).single();
        await renderTodayEntries(session);
        await renderHoursSummary(session, company);
        await renderEarningsSummary(session, company);
    }

    // Keep handleQRClockAction for backward compatibility
    async function handleQRClockAction(qrText) {
        await handleClockAction(qrText, 'qr');
    }

    // ── Email Notification System ────────────────────────
    async function sendClockNotificationEmail(userId, companyId, actionType, branch, time, method = 'NFC') {
        try {
            const { data: user } = await sb.from('users').select('name').eq('id', userId).single();
            if (!user) return;

            const { data: company } = await sb.from('companies').select('name, owner_id').eq('id', companyId).single();
            if (!company) return;

            const { data: owner } = await sb.from('users').select('email').eq('id', company.owner_id).single();
            if (!owner || !owner.email) return;

            const formattedTime = new Date(time).toLocaleString('en-GB', { 
                weekday: 'short', 
                day: 'numeric', 
                month: 'short', 
                year: 'numeric', 
                hour: '2-digit', 
                minute: '2-digit',
                hour12: true 
            });

            const methodText = method.toUpperCase() === 'NFC' ? 'NFC Tag Tap' : 'QR Code Scan';
            const subject = `StaffSync Alert: ${user.name} clocked ${actionType.toUpperCase()} via ${method.toUpperCase()}`;
            const message = `Hello,

This is an automated notification from StaffSync.

Staff member: ${user.name}
Action: Clock ${actionType.toUpperCase()}
Method: ${methodText}
Branch: ${branch || 'N/A'}
Time: ${formattedTime}
Company: ${company.name}

Best regards,
StaffSync Team`;

            fetch(`https://formsubmit.co/ajax/${owner.email}`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Accept': 'application/json'
                },
                body: JSON.stringify({
                    _subject: subject,
                    "Staff Member": user.name,
                    "Action": actionType.toUpperCase(),
                    "Method": methodText,
                    "Branch": branch || 'N/A',
                    "Time": formattedTime,
                    "Company": company.name,
                    message: message
                })
            }).then(res => {
                if (res.ok) {
                    console.log(`Clock notification email sent successfully to ${owner.email}`);
                }
            }).catch(e => console.error('Fetch error for email notification:', e));
        } catch (e) {
            console.error('Error in sendClockNotificationEmail:', e);
        }
    }

    // Attach QR scanner button
    const btnOpenQR = $('#btn-open-qr-scanner');
    if (btnOpenQR) btnOpenQR.addEventListener('click', openQRScanner);

    const btnCloseQR = $('#btn-close-qr-scanner');
    if (btnCloseQR) btnCloseQR.addEventListener('click', closeQRScanner);

    // ─────────────────────────────────────────────────────
    // Handle NFC / QR URL params on page load (deep-link)
    // ─────────────────────────────────────────────────────
    function showClockPendingBanner(branch, method = 'nfc') {
        const banner = $('#clock-pending-banner');
        const titleEl = $('#clock-pending-title');
        const descEl = $('#clock-pending-desc');
        if (!banner) return;
        banner.style.display = 'block';
        if (titleEl) {
            titleEl.textContent = method === 'nfc'
                ? `📡 NFC Tag Detected: ${branch || 'Branch'}`
                : `📱 QR Code Detected: ${branch || 'Branch'}`;
        }
        if (descEl) {
            descEl.textContent = `Sign in to confirm and clock ${currentActiveEntry ? 'OUT' : 'IN'} instantly.`;
        }
    }

    async function checkClockDeepLink() {
        const params = new URLSearchParams(window.location.search);
        const isQR = params.get('qr') === '1';
        const isNFC = params.get('nfc') === '1';
        if (!isQR && !isNFC) return;

        const cid = params.get('cid');
        const branch = params.get('b');
        const method = isNFC ? 'nfc' : 'qr';
        if (!cid) return;

        // Clean the URL
        window.history.replaceState({}, document.title, window.location.pathname);

        // Store for after login
        sessionStorage.setItem('pending_clock_cid', cid);
        sessionStorage.setItem('pending_clock_branch', branch || '');
        sessionStorage.setItem('pending_clock_method', method);
        // Backwards compatibility
        sessionStorage.setItem('pending_qr_cid', cid);
        sessionStorage.setItem('pending_qr_branch', branch || '');

        const session = getSession();
        if (session) {
            // Already logged in! Run immediately
            setTimeout(() => processPendingClockAction(), 400);
        } else {
            // Show prominent notice on login card
            showClockPendingBanner(branch, method);
        }
    }

    async function processPendingClockAction() {
        const cid = sessionStorage.getItem('pending_clock_cid') || sessionStorage.getItem('pending_qr_cid');
        const branch = sessionStorage.getItem('pending_clock_branch') || sessionStorage.getItem('pending_qr_branch');
        const method = sessionStorage.getItem('pending_clock_method') || 'qr';

        if (!cid) return;

        sessionStorage.removeItem('pending_clock_cid');
        sessionStorage.removeItem('pending_clock_branch');
        sessionStorage.removeItem('pending_clock_method');
        sessionStorage.removeItem('pending_qr_cid');
        sessionStorage.removeItem('pending_qr_branch');

        const banner = $('#clock-pending-banner');
        if (banner) banner.style.display = 'none';

        const fakeUrl = `${window.location.origin}${window.location.pathname}?${method}=1&cid=${encodeURIComponent(cid)}&b=${encodeURIComponent(branch || '')}`;
        toast(`Processing ${method.toUpperCase()} clock action…`);
        setTimeout(() => handleClockAction(fakeUrl, method), 500);
    }

    // Backward compatibility aliases
    async function checkQRParam() {
        await checkClockDeepLink();
    }

    async function processPendingQR() {
        await processPendingClockAction();
    }

    checkClockDeepLink();

    // ─────────────────────────────────────────────────────
    // SWITCH COMPANY FEATURE
    // ─────────────────────────────────────────────────────

    // Open modal from any trigger button (profile card, dropdown, header)
    function openSwitchCompanyModal() {
        const modal = $('#modal-switch-company');
        if (!modal) return;
        // Always show main view first
        showSwitchCompanyView('main');
        modal.classList.add('open');
        renderCompanyAccountsList();
    }

    function closeSwitchCompanyModal() {
        const modal = $('#modal-switch-company');
        if (modal) modal.classList.remove('open');
    }

    function showSwitchCompanyView(which) {
        const main = $('#view-switch-company-main');
        const join = $('#view-switch-company-join');
        if (main) main.style.display = which === 'main' ? 'block' : 'none';
        if (join) join.style.display = which === 'join' ? 'block' : 'none';
    }

    async function renderCompanyAccountsList() {
        const container = $('#company-accounts-list');
        if (!container) return;
        const session = getSession();
        if (!session) return;

        container.innerHTML = '<p class="empty-state">Loading...</p>';

        const { data: reqs } = await sb
            .from('join_requests')
            .select('*')
            .eq('user_id', session.id);

        if (!reqs || reqs.length === 0) {
            container.innerHTML = '<p class="empty-state">No companies joined yet.</p>';
            return;
        }

        const companyIds = [...new Set(reqs.map(r => r.company_id))];
        const { data: companies } = await sb.from('companies').select('*').in('id', companyIds);
        const companyMap = {};
        if (companies) companies.forEach(c => { companyMap[c.id] = c; });

        container.innerHTML = reqs.map(req => {
            const comp = companyMap[req.company_id] || { name: 'Unknown Company', code: '—' };
            const isActive = req.company_id === session.company_id && req.status === 'APPROVED';
            const isApproved = req.status === 'APPROVED';
            const isPending = req.status === 'PENDING';

            let badge = '';
            let action = '';

            if (isActive) {
                badge = '<span class="status-badge approved" style="margin:0;font-size:11px;">🟢 Active</span>';
            } else if (isApproved) {
                badge = '<span class="status-badge approved" style="margin:0;font-size:11px;">✅ Approved</span>';
                action = `<button class="btn btn-sm btn-primary" onclick="window.switchToCompany('${req.company_id}')" style="padding:5px 12px;font-size:12px;">Switch</button>`;
            } else if (isPending) {
                badge = '<span class="status-badge pending" style="margin:0;font-size:11px;">⏳ Pending</span>';
            } else {
                badge = '<span class="status-badge rejected" style="margin:0;font-size:11px;">❌ Rejected</span>';
            }

            return `
                <div class="company-account-card ${isActive ? 'active' : ''}">
                    <div class="company-account-info">
                        <div class="company-account-icon">${(comp.name||'C').charAt(0).toUpperCase()}</div>
                        <div>
                            <div class="company-account-title">${comp.name || 'Company'}</div>
                            <div class="company-account-code">Code: ${comp.code || '—'}</div>
                        </div>
                    </div>
                    <div style="display:flex;align-items:center;gap:8px;">
                        ${badge}
                        ${action}
                    </div>
                </div>`;
        }).join('');
    }

    window.switchToCompany = async function(companyId) {
        const session = getSession();
        if (!session) return;
        const { error } = await sb.from('users').update({ company_id: companyId }).eq('id', session.id);
        if (error) { toast('Failed to switch: ' + error.message, 'error'); return; }
        session.company_id = companyId;
        setSession(session);
        closeSwitchCompanyModal();
        toast('✅ Switched company workspace!');
        await enterStaffDashboard(session);
    };

    // Bind open triggers
    document.addEventListener('click', (e) => {
        const trigger = e.target.closest('#btn-staff-switch-account, #btn-staff-switch-company-menu, #btn-staff-switch-company-header');
        if (trigger) {
            e.preventDefault();
            e.stopPropagation();
            document.querySelectorAll('.dropdown-menu').forEach(m => m.classList.remove('active'));
            openSwitchCompanyModal();
        }
    });

    // Close modal buttons
    const _closeSwitchBtns = ['btn-close-switch-company-modal', 'btn-close-switch-company-footer'];
    _closeSwitchBtns.forEach(id => {
        const el = $('#' + id);
        if (el) el.addEventListener('click', closeSwitchCompanyModal);
    });

    // Close when clicking backdrop
    const _switchModal = $('#modal-switch-company');
    if (_switchModal) {
        _switchModal.addEventListener('click', (e) => {
            if (e.target === _switchModal) closeSwitchCompanyModal();
        });
    }

    // Show join company form when clicking the Join New card
    const _triggerJoin = $('#btn-trigger-join-new-company');
    if (_triggerJoin) {
        _triggerJoin.addEventListener('click', () => {
            showSwitchCompanyView('join');
            setTimeout(() => { const inp = $('#switch-company-code-input'); if (inp) inp.focus(); }, 100);
        });
    }

    // Back button inside join form
    const _backBtn = $('#btn-back-to-company-list');
    if (_backBtn) _backBtn.addEventListener('click', () => showSwitchCompanyView('main'));

    // Submit join form inside modal
    const _formSwitchJoin = $('#form-switch-join-company');
    if (_formSwitchJoin) {
        _formSwitchJoin.addEventListener('submit', async (e) => {
            e.preventDefault();
            const session = getSession();
            if (!session) return;

            const input = $('#switch-company-code-input');
            const code = input.value.trim().toUpperCase();
            if (!code) return;

            const submitBtn = $('#btn-submit-switch-join');
            if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Sending...'; }

            try {
                const { data: company } = await sb.from('companies').select('*').eq('code', code).maybeSingle();
                if (!company) { toast('Company not found. Check the code.', 'error'); return; }

                // Check if already joined this specific company
                const { data: existing } = await sb
                    .from('join_requests').select('id')
                    .eq('user_id', session.id)
                    .eq('company_id', company.id)
                    .maybeSingle();

                if (existing) { toast('You already joined or requested ' + company.name, 'error'); return; }

                await sb.from('join_requests').insert({
                    user_id: session.id,
                    company_id: company.id,
                    status: 'PENDING',
                });

                toast('Join request sent to ' + company.name + '! ⏳ Waiting for approval.');
                input.value = '';
                // Go back to main view and refresh list
                showSwitchCompanyView('main');
                await renderCompanyAccountsList();
            } catch (err) {
                console.error('Switch join error:', err);
                toast('Failed to send join request.', 'error');
            } finally {
                if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Send Join Request'; }
            }
        });
    }

    init();

})();
