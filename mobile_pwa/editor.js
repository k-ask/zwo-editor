let chart;
let segments = [];
let undoStack = [];
const MAX_UNDO = 30;
let userFtp = 200;
let currentMeta = {
    author: 'velo-ology',
    description: '',
    tags: []
};

// Zwift Power Zones
const ZONES = [
    { limit: 0.60, color: '#7f7f7f', bg: 'rgba(127, 127, 127, 0.2)' },
    { limit: 0.76, color: '#3284c9', bg: 'rgba(50, 132, 201, 0.2)' },
    { limit: 0.90, color: '#5aca5a', bg: 'rgba(90, 202, 90, 0.2)' },
    { limit: 1.05, color: '#ffca28', bg: 'rgba(255, 202, 40, 0.2)' },
    { limit: 1.19, color: '#ff6924', bg: 'rgba(255, 105, 36, 0.2)' },
    { limit: 99.9, color: '#ff3737', bg: 'rgba(255, 55, 55, 0.2)' }
];

function getZone(power) {
    const p = Number.isFinite(power) ? power : 0;
    for (let z of ZONES) if (p < z.limit) return z;
    return ZONES[ZONES.length - 1];
}

function getZoneBg(power) {
    return getZone(power).bg;
}

function toWatts(powerRatio) {
    const p = Number.isFinite(powerRatio) ? powerRatio : 0;
    return Math.round(p * userFtp);
}

// Escaping & Normalization Helpers
function escapeXml(unsafe) {
    if (unsafe === null || unsafe === undefined) return '';
    return String(unsafe).replace(/[<>&'"]/g, c => ({
        '<': '&lt;',
        '>': '&gt;',
        '&': '&amp;',
        "'": '&apos;',
        '"': '&quot;'
    }[c]));
}

function sanitizeFilename(name) {
    const cleaned = String(name || 'workout')
        .trim()
        .replace(/[\\/:*?"<>|]/g, '_')
        .replace(/\s+/g, '_');
    return cleaned || 'workout';
}

function normalizeTags(tags) {
    if (Array.isArray(tags)) {
        return tags.map(t => String(t).trim()).filter(Boolean);
    }
    if (typeof tags === 'string') {
        return tags.split(',').map(t => t.trim()).filter(Boolean);
    }
    return [];
}

// Time Helpers
function formatTime(seconds) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    const min = Math.floor(total / 60);
    const sec = total % 60;
    return `${min}:${String(sec).padStart(2, '0')}`;
}

function parseTime(input) {
    if (input === null || input === undefined) return 0;
    const raw = input.toString().trim();
    if (!raw) return 0;
    const parts = raw.split(':');
    if (parts.length === 2) {
        const m = parseInt(parts[0], 10);
        const s = parseInt(parts[1], 10);
        if (Number.isNaN(m) || Number.isNaN(s)) return NaN;
        return Math.max(0, m * 60 + s);
    }
    const val = parseInt(raw, 10);
    return Number.isNaN(val) ? NaN : Math.max(0, val);
}

// Undo Stack
function pushHistory() {
    undoStack.push(JSON.stringify(segments));
    if (undoStack.length > MAX_UNDO) {
        undoStack.shift();
    }
    updateUndoButton();
}

function updateUndoButton() {
    const btn = document.getElementById('undoBtn');
    if (btn) btn.disabled = undoStack.length === 0;
}

function undo() {
    if (undoStack.length === 0) return;
    segments = JSON.parse(undoStack.pop());
    updateUndoButton();
    updateUI();
}

function loadUserFtp() {
    try {
        const saved = parseInt(localStorage.getItem('zwo_user_ftp'), 10);
        if (Number.isFinite(saved) && saved >= 50 && saved <= 600) {
            userFtp = saved;
        }
    } catch (_) {}
    const ftpInput = document.getElementById('userFtp');
    if (ftpInput) {
        ftpInput.value = userFtp;
        ftpInput.addEventListener('change', () => {
            const v = parseInt(ftpInput.value, 10);
            if (Number.isFinite(v) && v >= 50 && v <= 600) {
                userFtp = v;
                try { localStorage.setItem('zwo_user_ftp', String(userFtp)); } catch (_) {}
                updateUI();
            } else {
                ftpInput.value = userFtp;
            }
        });
    }
}

document.addEventListener('DOMContentLoaded', () => {
    loadUserFtp();
    try {
        if (typeof Chart !== 'undefined') {
            initChart();
        } else {
            const gc = document.getElementById('graphContainer');
            if (gc) gc.innerHTML = "<div style='padding:20px;text-align:center;color:#666;'>Graph unavailable (offline)</div>";
        }
    } catch (e) {
        console.error("Chart init failed", e);
    }

    document.getElementById('loadBtn')?.addEventListener('click', () => document.getElementById('fileInput')?.click());
    document.getElementById('fileInput')?.addEventListener('change', loadFile);
    document.getElementById('saveBtn')?.addEventListener('click', saveWorkout);

    // Initial default segment (Warmup 10min) without polluting undo stack
    segments = [];
    addSegment('Warmup', { duration: 600, power_low: 0.25, power_high: 0.75 }, false);
    updateUndoButton();

    try {
        updateUI();

        const urlParams = new URLSearchParams(window.location.search);
        if (urlParams.has('segments')) {
            try {
                const segData = JSON.parse(decodeURIComponent(urlParams.get('segments')));
                const name = urlParams.get('name') ? decodeURIComponent(urlParams.get('name')) : 'Imported Workout';
                if (Array.isArray(segData)) {
                    segments = segData;
                    segments.forEach(s => { if (!s.id) s.id = Date.now() + Math.random(); });
                    const nameEl = document.getElementById('workoutName');
                    if (nameEl) nameEl.value = name;
                    document.title = name + " - ZWO Editor";
                    updateUI();
                }
            } catch (e) {
                console.error("Failed to parse URL segments", e);
            }
        }
    } catch (e) {
        console.error("UI update failed", e);
    }
});

function showModal() { document.getElementById('typeModal').style.display = 'flex'; }
function closeModal() { document.getElementById('typeModal').style.display = 'none'; }
function handleAdd(type, defaults = {}) {
    addSegment(type, defaults);
    closeModal();
}

function initChart() {
    const ctx = document.getElementById('workoutChart').getContext('2d');
    chart = new Chart(ctx, {
        type: 'line',
        data: {
            datasets: [{
                data: [], borderWidth: 0, pointRadius: 0, fill: true, tension: 0,
                segment: {
                    backgroundColor: c => {
                        const y = (c.p0.parsed.y + c.p1.parsed.y) / 2;
                        return getZone(y).color + 'cc';
                    }
                }
            }]
        },
        options: {
            animation: false, responsive: true, maintainAspectRatio: false,
            scales: {
                x: { type: 'linear', display: false },
                y: { display: false, beginAtZero: true, suggestedMax: 1.25 }
            },
            plugins: { legend: { display: false }, tooltip: { enabled: false } }
        }
    });
}

function updateUI() {
    renderSegmentsList();
    updateChart();
    updateStats();
}

function getTotalDurationSec() {
    let totalSec = 0;
    segments.forEach(s => {
        if (s.type === 'IntervalsT') {
            totalSec += (s.repeat || 0) * ((s.on_duration || 0) + (s.off_duration || 0));
        } else if (s.type === 'IntervalsBlock3') {
            totalSec += (s.repeat || 0) * ((s.dur1 || 0) + (s.dur2 || 0) + (s.dur3 || 0));
        } else {
            totalSec += s.duration || 0;
        }
    });
    return totalSec;
}

function buildPowerSeries1s() {
    const vals = [];
    const pushRamp = (dur, lo, hi) => {
        const n = Math.max(0, Math.round(dur || 0));
        if (n <= 0) return;
        const a = Number.isFinite(lo) ? lo : 0;
        const b = Number.isFinite(hi) ? hi : a;
        if (n === 1) { vals.push((a + b) / 2); return; }
        for (let i = 0; i < n; i++) vals.push(a + (b - a) * (i / (n - 1)));
    };
    const pushSteady = (dur, p) => {
        const n = Math.max(0, Math.round(dur || 0));
        const val = Number.isFinite(p) ? p : 0;
        for (let i = 0; i < n; i++) vals.push(val);
    };
    segments.forEach(s => {
        if (s.type === 'SteadyState') {
            pushSteady(s.duration, s.power);
        } else if (s.type === 'IntervalsT') {
            const r = Math.max(0, Math.round(s.repeat || 0));
            for (let i = 0; i < r; i++) {
                pushSteady(s.on_duration, s.on_power);
                pushSteady(s.off_duration, s.off_power);
            }
        } else if (s.type === 'IntervalsBlock3') {
            const r = Math.max(0, Math.round(s.repeat || 0));
            for (let i = 0; i < r; i++) {
                pushSteady(s.dur1, s.pwr1);
                pushSteady(s.dur2, s.pwr2);
                pushSteady(s.dur3, s.pwr3);
            }
        } else if (['Warmup', 'CoolDown', 'Cooldown', 'Ramp'].includes(s.type)) {
            pushRamp(s.duration, s.power_low, s.power_high);
        } else {
            pushSteady(s.duration, 0.5);
        }
    });
    return vals;
}

function calculateIF() {
    const p = buildPowerSeries1s();
    if (p.length === 0) return 0;
    const win = 30;
    if (p.length < win) {
        let s4 = 0;
        for (let i = 0; i < p.length; i++) s4 += Math.pow(p[i], 4);
        return Math.pow(s4 / p.length, 0.25);
    }
    let rollingSum = 0;
    for (let i = 0; i < win; i++) rollingSum += p[i];
    let sum4 = Math.pow(rollingSum / win, 4);
    let count = 1;
    for (let i = win; i < p.length; i++) {
        rollingSum += p[i] - p[i - win];
        sum4 += Math.pow(rollingSum / win, 4);
        count++;
    }
    return Math.pow(sum4 / count, 0.25);
}

function calculateTSS() {
    const totalSec = getTotalDurationSec();
    if (totalSec <= 0) return 0;
    const ifVal = calculateIF();
    return Math.round(100 * (totalSec / 3600) * ifVal * ifVal);
}

function updateStats() {
    const totalSec = getTotalDurationSec();
    const durEl = document.getElementById('totalDuration');
    if (durEl) durEl.innerText = formatTime(totalSec);
    const tssEl = document.getElementById('totalTSS');
    if (tssEl) tssEl.innerText = `TSS: ${calculateTSS()}`;
    const ifEl = document.getElementById('totalIF');
    if (ifEl) ifEl.innerText = `IF: ${calculateIF().toFixed(2)}`;
}

function updateChart() {
    const data = [];
    let currentTime = 0;
    segments.forEach(s => {
        if (['Warmup', 'CoolDown', 'Ramp'].includes(s.type)) {
            data.push({ x: currentTime, y: s.power_low });
            currentTime += s.duration;
            data.push({ x: currentTime, y: s.power_high });
        } else if (s.type === 'SteadyState') {
            data.push({ x: currentTime, y: s.power });
            currentTime += s.duration;
            data.push({ x: currentTime, y: s.power });
        } else if (s.type === 'IntervalsT') {
            for (let i = 0; i < s.repeat; i++) {
                data.push({ x: currentTime, y: s.on_power });
                currentTime += s.on_duration;
                data.push({ x: currentTime, y: s.on_power });
                data.push({ x: currentTime, y: s.off_power });
                currentTime += s.off_duration;
                data.push({ x: currentTime, y: s.off_power });
            }
        } else if (s.type === 'IntervalsBlock3') {
            for (let i = 0; i < s.repeat; i++) {
                data.push({ x: currentTime, y: s.pwr1 });
                currentTime += s.dur1;
                data.push({ x: currentTime, y: s.pwr1 });
                data.push({ x: currentTime, y: s.pwr2 });
                currentTime += s.dur2;
                data.push({ x: currentTime, y: s.pwr2 });
                data.push({ x: currentTime, y: s.pwr3 });
                currentTime += s.dur3;
                data.push({ x: currentTime, y: s.pwr3 });
            }
        } else {
            data.push({ x: currentTime, y: 0.5 });
            currentTime += s.duration;
            data.push({ x: currentTime, y: 0.5 });
        }
    });
    if (chart) {
        try {
            chart.data.datasets[0].data = data;
            chart.update();
        } catch (e) {
            console.warn("Chart update failed", e);
        }
    }
}

function addSegment(type, defaults = {}, recordHistory = true) {
    if (recordHistory) pushHistory();

    const base = { id: Date.now() + Math.random(), type, duration: 300 };
    if (type === 'Warmup' || type === 'Ramp') { base.power_low = 0.25; base.power_high = 0.75; }
    else if (type === 'CoolDown') { base.power_low = 0.75; base.power_high = 0.25; }
    else if (type === 'SteadyState') { base.power = 0.85; }
    else if (type === 'IntervalsT') { base.repeat = 5; base.on_duration = 60; base.off_duration = 60; base.on_power = 1.0; base.off_power = 0.5; base.duration = 0; }
    else if (type === 'IntervalsBlock3') {
        base.repeat = 3;
        base.dur1 = 60; base.pwr1 = 0.65;
        base.dur2 = 60; base.pwr2 = 0.85;
        base.dur3 = 60; base.pwr3 = 1.05;
        base.duration = 0;
    } else if (type === 'FreeRide') {
        base.duration = 600;
    }

    segments.push({ ...base, ...defaults });
    updateUI();
}

function removeSegment(id) {
    pushHistory();
    segments = segments.filter(s => s.id !== id);
    updateUI();
}

function moveSegment(id, dir) {
    const idx = segments.findIndex(s => s.id === id);
    if (idx === -1) return;
    const newIdx = idx + dir;
    if (newIdx >= 0 && newIdx < segments.length) {
        pushHistory();
        const temp = segments[idx];
        segments[idx] = segments[newIdx];
        segments[newIdx] = temp;
        updateUI();
    }
}

function updateSegment(id, field, value) {
    const s = segments.find(s => s.id === id);
    if (!s) return;

    if (field.includes('power') || field.includes('pwr')) {
        const pct = parseFloat(value);
        if (!Number.isFinite(pct)) { updateUI(); return; }
        pushHistory();
        s[field] = Math.min(3.0, Math.max(0.10, pct / 100));
    } else if (field.includes('duration') || field.includes('dur')) {
        const sec = parseTime(value);
        if (!Number.isFinite(sec) || sec < 1) { updateUI(); return; }
        pushHistory();
        s[field] = Math.min(36000, sec);
    } else {
        const rep = parseInt(value, 10);
        if (!Number.isFinite(rep) || rep < 1) { updateUI(); return; }
        pushHistory();
        s[field] = Math.min(200, rep);
    }
    updateUI();
}

function copySegment(id) {
    const idx = segments.findIndex(s => s.id === id);
    if (idx === -1) return;
    pushHistory();
    const newSegment = JSON.parse(JSON.stringify(segments[idx]));
    newSegment.id = Date.now() + Math.random();
    segments.splice(idx + 1, 0, newSegment);
    updateUI();
}

function clearAllSegments() {
    if (segments.length === 0) return;
    if (!confirm('すべてのセグメントを削除しますか？')) return;
    pushHistory();
    segments = [];
    updateUI();
}

// Touch-friendly Drag and Drop
let touchStartY = 0;
let draggedElement = null;
let initialIdx = -1;
let dragSnapshot = null;

function handleTouchStart(e) {
    if (!e.target.closest('.drag-handle-icon')) return;
    draggedElement = e.currentTarget.closest('.segment-item');
    if (!draggedElement) return;
    dragSnapshot = JSON.stringify(segments);
    const touch = e.touches[0];
    touchStartY = touch.clientY;
    initialIdx = parseInt(draggedElement.dataset.index, 10);
    draggedElement.style.transition = 'none';
    draggedElement.style.opacity = '0.7';
    draggedElement.style.zIndex = '1000';
    document.body.style.overflow = 'hidden';
}

function handleTouchMove(e) {
    if (!draggedElement) return;
    const touch = e.touches[0];
    const diff = touch.clientY - touchStartY;
    if (e.cancelable) e.preventDefault();
    draggedElement.style.transform = `translateY(${diff}px)`;

    const elements = Array.from(document.querySelectorAll('.segment-item'));
    const target = elements.find(el => {
        if (el === draggedElement) return false;
        const rect = el.getBoundingClientRect();
        return touch.clientY > rect.top && touch.clientY < rect.bottom;
    });

    if (target) {
        const targetIdx = parseInt(target.dataset.index, 10);
        if (targetIdx !== initialIdx) {
            const item = segments.splice(initialIdx, 1)[0];
            segments.splice(targetIdx, 0, item);
            initialIdx = targetIdx;
            renderSegmentsList();
            draggedElement = document.querySelector(`[data-id="${item.id}"]`);
            if (draggedElement) {
                draggedElement.style.opacity = '0.7';
                draggedElement.style.zIndex = '1000';
                draggedElement.style.transform = `translateY(${diff}px)`;
            }
            touchStartY = touch.clientY - diff;
        }
    }
}

function handleTouchEnd() {
    if (!draggedElement) return;
    if (dragSnapshot && dragSnapshot !== JSON.stringify(segments)) {
        undoStack.push(dragSnapshot);
        if (undoStack.length > MAX_UNDO) undoStack.shift();
        updateUndoButton();
    }
    dragSnapshot = null;
    draggedElement.style.opacity = '1';
    draggedElement.style.transform = '';
    draggedElement.style.zIndex = '';
    draggedElement = null;
    document.body.style.overflow = '';
    updateUI();
}

function renderSegmentsList() {
    const list = document.getElementById('segmentsList');
    if (!list) return;
    list.innerHTML = '';

    segments.forEach((s, index) => {
        const div = document.createElement('div');
        div.className = 'segment-item';
        div.dataset.id = s.id;
        div.dataset.index = index;
        div.style.borderLeftColor = getZone(s.power || s.power_high || 0.5).color;

        if (['Warmup', 'CoolDown', 'Ramp'].includes(s.type)) {
            div.style.background = `linear-gradient(90deg, ${getZoneBg(s.power_low)}, ${getZoneBg(s.power_high)})`;
        } else if (s.type === 'IntervalsBlock3') {
            div.style.background = `linear-gradient(90deg, ${getZoneBg(s.pwr1)}, ${getZoneBg(s.pwr2)}, ${getZoneBg(s.pwr3)})`;
        }

        const mkInput = (label, val, field, type = 'number', unit = '') => `
            <div class="seg-input-group">
                <label>${label}</label>
                <input type="${type}" value="${val}" onchange="updateSegment(${s.id}, '${field}', this.value)">
                ${unit ? `<span class="unit-label">${unit}</span>` : ''}
            </div>`;

        let inputs = '';
        if (s.type === 'SteadyState') {
            inputs += mkInput('Dur', formatTime(s.duration), 'duration', 'text');
            inputs += mkInput('PWR', Math.round((s.power || 0) * 100), 'power', 'number', `% (${toWatts(s.power)}W)`);
        } else if (['Warmup', 'CoolDown', 'Ramp'].includes(s.type)) {
            inputs += mkInput('Dur', formatTime(s.duration), 'duration', 'text');
            inputs += mkInput('Start', Math.round((s.power_low || 0) * 100), 'power_low', 'number', `% (${toWatts(s.power_low)}W)`);
            inputs += mkInput('End', Math.round((s.power_high || 0) * 100), 'power_high', 'number', `% (${toWatts(s.power_high)}W)`);
        } else if (s.type === 'IntervalsT') {
            inputs += mkInput('Reps', s.repeat, 'repeat');
            inputs += mkInput('On', formatTime(s.on_duration), 'on_duration', 'text');
            inputs += mkInput('Pwr', Math.round((s.on_power || 0) * 100), 'on_power', 'number', `% (${toWatts(s.on_power)}W)`);
            inputs += mkInput('Off', formatTime(s.off_duration), 'off_duration', 'text');
            inputs += mkInput('Pwr', Math.round((s.off_power || 0) * 100), 'off_power', 'number', `% (${toWatts(s.off_power)}W)`);
        } else if (s.type === 'IntervalsBlock3') {
            inputs += mkInput('Reps', s.repeat, 'repeat', 'number');
            inputs += `<div style="width:100%; height:1px; background:#444; margin:4px 0;"></div>`;
            inputs += mkInput('D1', formatTime(s.dur1), 'dur1', 'text');
            inputs += mkInput('P1', Math.round((s.pwr1 || 0) * 100), 'pwr1', 'number', `% (${toWatts(s.pwr1)}W)`);
            inputs += `<div style="flex-basis:100%"></div>`;
            inputs += mkInput('D2', formatTime(s.dur2), 'dur2', 'text');
            inputs += mkInput('P2', Math.round((s.pwr2 || 0) * 100), 'pwr2', 'number', `% (${toWatts(s.pwr2)}W)`);
            inputs += `<div style="flex-basis:100%"></div>`;
            inputs += mkInput('D3', formatTime(s.dur3), 'dur3', 'text');
            inputs += mkInput('P3', Math.round((s.pwr3 || 0) * 100), 'pwr3', 'number', `% (${toWatts(s.pwr3)}W)`);
        } else {
            inputs += mkInput('Dur', formatTime(s.duration), 'duration', 'text');
        }

        let labelType = s.type;
        if (s.type === 'SteadyState') {
            labelType = `Zone ${ZONES.indexOf(getZone(s.power)) + 1}`;
        }

        div.innerHTML = `
            <div class="segment-header">
                <span class="segment-type" style="display:flex; align-items:center;">
                    <span class="drag-handle-icon" style="margin-right:8px; color:#666; font-size:1.4rem; padding:0 10px 0 0; touch-action:none;">☰</span>
                    ${labelType}
                </span>
                <div class="segment-actions">
                    <button class="btn-icon" onclick="moveSegment(${s.id}, -1)">▲</button>
                    <button class="btn-icon" onclick="moveSegment(${s.id}, 1)">▼</button>
                    <button class="btn-icon" onclick="copySegment(${s.id})" title="Duplicate">❐</button>
                    <button class="btn-icon" onclick="removeSegment(${s.id})">✕</button>
                </div>
            </div>
            <div class="segment-details">${inputs}</div>
        `;
        list.appendChild(div);

        const header = div.querySelector('.segment-header');
        header.addEventListener('touchstart', handleTouchStart, { passive: false });
        header.addEventListener('touchmove', handleTouchMove, { passive: false });
        header.addEventListener('touchend', handleTouchEnd);
    });
}

// --- ZWO Generation & Parsing ---
function generateZWO(workout) {
    const meta = workout.metadata || {
        name: workout.name || "Mobile Workout",
        author: workout.author || "velo-ology",
        description: workout.description || "",
        sport_type: "bike",
        tags: workout.tags || []
    };
    const tags = normalizeTags(meta.tags);

    let xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`;
    xml += `<workout_file>\n`;
    xml += `    <author>${escapeXml(meta.author || "velo-ology")}</author>\n`;
    xml += `    <name>${escapeXml(meta.name || "Mobile Workout")}</name>\n`;
    xml += `    <description>${escapeXml(meta.description || "")}</description>\n`;
    xml += `    <sportType>${escapeXml(meta.sport_type || 'bike')}</sportType>\n`;
    xml += `    <tags>\n`;
    tags.forEach(tag => {
        xml += `        <tag name="${escapeXml(tag)}"/>\n`;
    });
    xml += `    </tags>\n`;
    xml += `    <workout>\n`;

    (workout.segments || []).forEach(s => {
        if (s.type === 'SteadyState') {
            xml += `        <SteadyState Duration="${s.duration}" Power="${s.power}"/>\n`;
        } else if (['Warmup', 'CoolDown', 'Ramp'].includes(s.type)) {
            xml += `        <${s.type} Duration="${s.duration}" PowerLow="${s.power_low}" PowerHigh="${s.power_high}"/>\n`;
        } else if (s.type === 'IntervalsT') {
            xml += `        <IntervalsT Repeat="${s.repeat}" OnDuration="${s.on_duration}" OffDuration="${s.off_duration}" OnPower="${s.on_power}" OffPower="${s.off_power}"/>\n`;
        } else if (s.type === 'IntervalsBlock3') {
            for (let i = 0; i < (s.repeat || 0); i++) {
                xml += `        <SteadyState Duration="${s.dur1}" Power="${s.pwr1}"/>\n`;
                xml += `        <SteadyState Duration="${s.dur2}" Power="${s.pwr2}"/>\n`;
                xml += `        <SteadyState Duration="${s.dur3}" Power="${s.pwr3}"/>\n`;
            }
        } else if (s.type === 'FreeRide') {
            xml += `        <FreeRide Duration="${s.duration}"/>\n`;
        } else if (s.type === 'MaxEffort') {
            xml += `        <MaxEffort Duration="${s.duration}"/>\n`;
        }
    });
    xml += `    </workout>\n`;
    xml += `</workout_file>`;
    return xml;
}

function parseZWO(xmlContent) {
    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(xmlContent, "text/xml");
    if (xmlDoc.getElementsByTagName("parsererror").length > 0) {
        throw new Error("Invalid XML format");
    }

    const getName = (tag) => xmlDoc.getElementsByTagName(tag)[0]?.textContent || "";
    const metadata = {
        name: getName("name") || "Imported Workout",
        author: getName("author") || "Zwifter",
        description: getName("description"),
        sport_type: getName("sportType") || "bike",
        tags: []
    };

    const tagElems = xmlDoc.getElementsByTagName("tag");
    for (let i = 0; i < tagElems.length; i++) {
        const name = tagElems[i].getAttribute("name");
        if (name) metadata.tags.push(name);
    }

    const segmentsList = [];
    const workoutElem = xmlDoc.getElementsByTagName("workout")[0];
    if (workoutElem) {
        for (let i = 0; i < workoutElem.children.length; i++) {
            const child = workoutElem.children[i];
            const rawType = child.tagName;
            const type = rawType === 'Cooldown' ? 'CoolDown' : rawType;
            const attr = (name) => child.getAttribute(name);
            const parseFloatOrZero = (val) => parseFloat(val) || 0;
            const parseIntOrZero = (val) => parseInt(val, 10) || 0;

            let segment = {
                type: type,
                duration: parseIntOrZero(attr("Duration"))
            };

            if (['Warmup', 'CoolDown', 'Ramp'].includes(type)) {
                segment.power_low = parseFloatOrZero(attr("PowerLow"));
                segment.power_high = parseFloatOrZero(attr("PowerHigh"));
            } else if (type === 'SteadyState') {
                segment.power = parseFloatOrZero(attr("Power"));
            } else if (type === 'IntervalsT') {
                segment.repeat = parseIntOrZero(attr("Repeat"));
                segment.on_duration = parseIntOrZero(attr("OnDuration"));
                segment.off_duration = parseIntOrZero(attr("OffDuration"));
                segment.on_power = parseFloatOrZero(attr("OnPower"));
                segment.off_power = parseFloatOrZero(attr("OffPower"));
                segment.duration = segment.repeat * (segment.on_duration + segment.off_duration);
            }
            segmentsList.push(segment);
        }
    }

    return { metadata, segments: segmentsList };
}

function triggerDownload(xml, filename) {
    const blob = new Blob([xml], { type: "application/xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 100);
}

function saveWorkout() {
    const nameEl = document.getElementById('workoutName');
    const name = (nameEl && nameEl.value.trim()) || "Mobile Workout";
    const workout = {
        metadata: {
            name: name,
            author: currentMeta.author || "velo-ology",
            description: currentMeta.description || "",
            tags: normalizeTags(currentMeta.tags),
            sport_type: 'bike'
        },
        segments: segments
    };
    try {
        const xml = generateZWO(workout);
        triggerDownload(xml, `${sanitizeFilename(name)}.zwo`);
    } catch (e) {
        console.error(e);
        alert("Failed to generate ZWO file.");
    }
}

function findLibraryEntry(id) {
    if (String(id).startsWith('tmp_')) {
        return getTempSaves().find(w => String(w.id) === String(id)) || null;
    }
    if (typeof STATIC_WORKOUTS !== 'undefined') {
        return STATIC_WORKOUTS.find(w => String(w.id) === String(id)) || null;
    }
    return null;
}

function downloadLibraryWorkout(id) {
    const item = findLibraryEntry(id);
    if (!item) return;
    try {
        const xml = generateZWO(item);
        const filename = `${sanitizeFilename(item.name || "workout")}.zwo`;
        triggerDownload(xml, filename);
    } catch (e) {
        console.error(e);
        alert("Failed to download workout.");
    }
}

function loadFile(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function (ev) {
        try {
            const data = parseZWO(ev.target.result);
            pushHistory();
            const nameEl = document.getElementById('workoutName');
            if (nameEl) nameEl.value = data.metadata.name;
            currentMeta = {
                author: data.metadata.author,
                description: data.metadata.description,
                tags: data.metadata.tags
            };
            segments = data.segments.map(s => ({ ...s, id: Date.now() + Math.random() }));
            updateUI();
        } catch (err) {
            console.error(err);
            alert("Failed to parse ZWO file.");
        } finally {
            e.target.value = '';
        }
    };
    reader.readAsText(file);
}

// --- Workout Library & Temp Save (shared localStorage key) ---
function getTempSaves() {
    try {
        const data = localStorage.getItem('zwo_temp_saves');
        return data ? JSON.parse(data) : [];
    } catch (_) {
        return [];
    }
}

function saveToLibrary() {
    const libNameEl = document.getElementById('libSaveName');
    const customName = libNameEl ? libNameEl.value.trim() : '';
    tempSave(true, customName || undefined);
}

function tempSave(fromModal = false, customName = undefined) {
    if (segments.length === 0) {
        alert('Workout is empty! Nothing to save.');
        return;
    }
    const nameEl = document.getElementById('workoutName');
    const mainName = nameEl ? nameEl.value.trim() : '';
    const name = (customName && customName.trim()) || mainName || 'Mobile Workout';
    const lib = getTempSaves();

    const newEntry = {
        id: 'tmp_' + Date.now(),
        name: name,
        date: new Date().toLocaleDateString() + ' ' + new Date().toLocaleTimeString(),
        segments: JSON.parse(JSON.stringify(segments)),
        metadata: {
            name: name,
            author: currentMeta.author || 'velo-ology',
            description: currentMeta.description || '',
            tags: normalizeTags(currentMeta.tags),
            sport_type: 'bike'
        },
        source: 'local'
    };

    lib.unshift(newEntry);
    localStorage.setItem('zwo_temp_saves', JSON.stringify(lib));

    if (fromModal) {
        renderLibrary();
    } else {
        alert('Saved to Temp Storage!');
    }
}

function deleteTempSave(id) {
    if (!confirm('Delete this temp save?')) return;
    const lib = getTempSaves().filter(item => String(item.id) !== String(id));
    localStorage.setItem('zwo_temp_saves', JSON.stringify(lib));
    renderLibrary();
}

function openLibrary() {
    document.getElementById('libraryModal').style.display = 'flex';
    const libNameEl = document.getElementById('libSaveName');
    const nameEl = document.getElementById('workoutName');
    if (libNameEl && nameEl) libNameEl.value = nameEl.value;
    renderLibrary();
}

function closeLibrary() {
    document.getElementById('libraryModal').style.display = 'none';
}

function loadFromLibrary(id) {
    const entry = findLibraryEntry(id);
    if (!entry) return;
    pushHistory();
    segments = JSON.parse(JSON.stringify(entry.segments));
    segments.forEach(s => s.id = Date.now() + Math.random());

    const meta = entry.metadata || entry;
    const nameEl = document.getElementById('workoutName');
    if (nameEl) nameEl.value = meta.name || entry.name || 'Mobile Workout';
    currentMeta = {
        author: meta.author || 'velo-ology',
        description: meta.description || '',
        tags: normalizeTags(meta.tags)
    };
    updateUI();
    closeLibrary();
}

function buildLibItemElement(item, isTemp) {
    const div = document.createElement('div');
    div.className = 'lib-item';

    const info = document.createElement('div');
    info.className = 'lib-info';
    const nameEl = document.createElement('div');
    nameEl.className = 'lib-name';
    nameEl.textContent = item.name || 'Untitled';
    const dateEl = document.createElement('div');
    dateEl.className = 'lib-date';
    const segCount = item.segments ? item.segments.length : 0;
    dateEl.textContent = isTemp
        ? `${item.date || ''} • ${segCount} segs`
        : `${item.description || ''} • ${segCount} segs`;
    info.appendChild(nameEl);
    info.appendChild(dateEl);

    const actions = document.createElement('div');
    actions.className = 'lib-actions';

    const loadBtn = document.createElement('button');
    loadBtn.className = 'lib-btn lib-load';
    loadBtn.textContent = 'Load';
    loadBtn.addEventListener('click', () => loadFromLibrary(item.id));
    actions.appendChild(loadBtn);

    const dlBtn = document.createElement('button');
    dlBtn.className = 'lib-btn lib-dl';
    dlBtn.textContent = 'DL';
    dlBtn.style.cssText = 'background:#444; color:white; border:none; padding:6px 10px; border-radius:4px;';
    dlBtn.addEventListener('click', () => downloadLibraryWorkout(item.id));
    actions.appendChild(dlBtn);

    if (isTemp) {
        const delBtn = document.createElement('button');
        delBtn.className = 'lib-btn lib-del';
        delBtn.textContent = 'Del';
        delBtn.addEventListener('click', () => deleteTempSave(item.id));
        actions.appendChild(delBtn);
    }

    div.appendChild(info);
    div.appendChild(actions);
    return div;
}

function renderLibrary() {
    const list = document.getElementById('libraryList');
    if (!list) return;
    list.innerHTML = '';

    const tempSaves = getTempSaves();
    if (tempSaves.length > 0) {
        const header = document.createElement('div');
        header.style.cssText = 'color:#888; font-size:0.8rem; font-weight:bold; padding:6px 10px; background:#222;';
        header.textContent = 'Temp Saved (Local)';
        list.appendChild(header);
        tempSaves.forEach(item => list.appendChild(buildLibItemElement(item, true)));
    }

    const staticHeader = document.createElement('div');
    staticHeader.style.cssText = 'color:#888; font-size:0.8rem; font-weight:bold; padding:6px 10px; background:#222;';
    staticHeader.textContent = 'Standard Library';
    list.appendChild(staticHeader);

    if (typeof STATIC_WORKOUTS === 'undefined' || STATIC_WORKOUTS.length === 0) {
        const msg = document.createElement('div');
        msg.style.cssText = 'padding:20px; text-align:center; color:#888;';
        msg.textContent = 'No workouts found in workouts.js';
        list.appendChild(msg);
        return;
    }

    STATIC_WORKOUTS.forEach(item => list.appendChild(buildLibItemElement(item, false)));
}
