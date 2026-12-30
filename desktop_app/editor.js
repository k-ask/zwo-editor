let chart;
let segments = [];
let dragSrcEl = null;
let undoStack = [];
const MAX_UNDO = 30;
let userFtp = 200;

// Zwift Power Zones (approximate)
const ZONES = [
    { limit: 0.60, color: '#7f7f7f', bg: 'rgba(127, 127, 127, 0.8)' }, // Z1 Gray
    { limit: 0.76, color: '#3284c9', bg: 'rgba(50, 132, 201, 0.8)' },  // Z2 Blue
    { limit: 0.90, color: '#5aca5a', bg: 'rgba(90, 202, 90, 0.8)' },   // Z3 Green
    { limit: 1.05, color: '#ffca28', bg: 'rgba(255, 202, 40, 0.8)' },  // Z4 Yellow
    { limit: 1.19, color: '#ff6924', bg: 'rgba(255, 105, 36, 0.8)' },  // Z5 Orange
    { limit: 99.9, color: '#ff3737', bg: 'rgba(255, 55, 55, 0.8)' }    // Z6 Red
];

function getZone(power) {
    const p = Number.isFinite(power) ? power : 0;
    for (let z of ZONES) {
        if (p < z.limit) return z;
    }
    return ZONES[ZONES.length - 1];
}

function getZoneBg(power) {
    return getZone(power).bg.replace('0.8)', '0.2)');
}

function getZoneColor(power) {
    return getZone(power).color;
}

function toWatts(powerRatio) {
    const p = Number.isFinite(powerRatio) ? powerRatio : 0;
    return Math.round(p * userFtp);
}

// Escaping & Normalization Helpers
function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/[&<>"']/g, c => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[c]));
}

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
    } catch (_) { /* ignore storage errors */ }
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
    initChart();

    document.getElementById('saveBtn')?.addEventListener('click', saveWorkout);
    document.getElementById('loadBtn')?.addEventListener('click', () => document.getElementById('fileInput')?.click());
    document.getElementById('fileInput')?.addEventListener('change', loadFile);

    document.addEventListener('keydown', (e) => {
        const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
        if (tag === 'input' || tag === 'textarea') return;
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
            e.preventDefault();
            undo();
        }
    });

    // Initial default segment (Warmup 10min) without polluting undo stack
    addSegment('Warmup', { duration: 600, power_low: 0.25, power_high: 0.75 }, false);
    updateUndoButton();
    updateUI();
});

function initChart() {
    const ctx = document.getElementById('workoutChart').getContext('2d');
    chart = new Chart(ctx, {
        type: 'line',
        data: {
            datasets: [{
                label: 'Power Profile',
                data: [],
                borderWidth: 0,
                pointRadius: 0,
                fill: true,
                tension: 0,
                segment: {
                    backgroundColor: c => {
                        const p0 = c.p0;
                        const p1 = c.p1;
                        const y0 = p0.parsed.y;
                        const y1 = p1.parsed.y;
                        if (!p0.x || !p1.x) {
                            return getZone((y0 + y1) / 2).bg;
                        }
                        const gradient = ctx.createLinearGradient(p0.x, 0, p1.x, 0);
                        gradient.addColorStop(0, getZone(y0).bg);
                        gradient.addColorStop(1, getZone(y1).bg);
                        return gradient;
                    }
                }
            }]
        },
        options: {
            animation: false,
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                x: {
                    type: 'linear',
                    position: 'bottom',
                    title: { display: true, text: 'Time (min)', color: '#aaa' },
                    ticks: { color: '#aaa' },
                    grid: { color: '#333' }
                },
                y: {
                    title: { display: true, text: 'Power (% FTP)', color: '#aaa' },
                    ticks: {
                        color: '#aaa',
                        callback: function (value) { return Math.round(value * 100) + '%'; }
                    },
                    grid: { color: '#333' },
                    beginAtZero: true,
                    suggestedMax: 1.5
                }
            },
            plugins: {
                legend: { display: false },
                tooltip: {
                    callbacks: {
                        label: function (context) {
                            const ratio = context.parsed.y;
                            return `${Math.round(ratio * 100)}% FTP (${toWatts(ratio)}W)`;
                        }
                    }
                }
            }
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
    const hours = Math.floor(totalSec / 3600);
    const min = Math.floor((totalSec % 3600) / 60);
    const sec = totalSec % 60;

    const timeStr = hours > 0
        ? `${hours}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
        : `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;

    const durEl = document.getElementById('totalDuration');
    if (durEl) durEl.innerText = timeStr;
    const tssElem = document.getElementById('totalTSS');
    if (tssElem) tssElem.innerText = calculateTSS();
    const ifElem = document.getElementById('totalIF');
    if (ifElem) ifElem.innerText = calculateIF().toFixed(2);
}

function updateChart() {
    const data = [];
    let currentTime = 0;

    segments.forEach(s => {
        if (s.type === 'Warmup' || s.type === 'CoolDown' || s.type === 'Ramp') {
            data.push({ x: currentTime / 60, y: s.power_low });
            currentTime += s.duration;
            data.push({ x: currentTime / 60, y: s.power_high });
        } else if (s.type === 'SteadyState') {
            data.push({ x: currentTime / 60, y: s.power });
            currentTime += s.duration;
            data.push({ x: currentTime / 60, y: s.power });
        } else if (s.type === 'IntervalsT') {
            for (let i = 0; i < s.repeat; i++) {
                data.push({ x: currentTime / 60, y: s.on_power });
                currentTime += s.on_duration;
                data.push({ x: currentTime / 60, y: s.on_power });
                data.push({ x: currentTime / 60, y: s.off_power });
                currentTime += s.off_duration;
                data.push({ x: currentTime / 60, y: s.off_power });
            }
        } else if (s.type === 'IntervalsBlock3') {
            for (let i = 0; i < s.repeat; i++) {
                data.push({ x: currentTime / 60, y: s.pwr1 });
                currentTime += s.dur1;
                data.push({ x: currentTime / 60, y: s.pwr1 });
                data.push({ x: currentTime / 60, y: s.pwr2 });
                currentTime += s.dur2;
                data.push({ x: currentTime / 60, y: s.pwr2 });
                data.push({ x: currentTime / 60, y: s.pwr3 });
                currentTime += s.dur3;
                data.push({ x: currentTime / 60, y: s.pwr3 });
            }
        } else {
            data.push({ x: currentTime / 60, y: 0.5 });
            currentTime += s.duration;
            data.push({ x: currentTime / 60, y: 0.5 });
        }
    });

    if (chart) {
        chart.data.datasets[0].data = data;
        chart.update();
    }
}

function addSegment(type, defaults = {}, recordHistory = true) {
    if (recordHistory) pushHistory();

    const base = {
        id: Date.now() + Math.random(),
        type: type,
        duration: 300,
        text: ""
    };

    if (type === 'Warmup' || type === 'Ramp') {
        base.power_low = 0.25;
        base.power_high = 0.75;
    } else if (type === 'CoolDown') {
        base.power_low = 0.75;
        base.power_high = 0.25;
    } else if (type === 'SteadyState') {
        base.power = 0.75;
    } else if (type === 'IntervalsT') {
        base.repeat = 5;
        base.on_duration = 60;
        base.off_duration = 60;
        base.on_power = 1.0;
        base.off_power = 0.5;
        base.duration = 0;
    } else if (type === 'IntervalsBlock3') {
        base.repeat = 3;
        base.dur1 = 60; base.pwr1 = 0.65;
        base.dur2 = 60; base.pwr2 = 0.85;
        base.dur3 = 60; base.pwr3 = 1.05;
        base.duration = 0;
    } else if (type === 'FreeRide') {
        base.duration = 600;
    }

    const newSegment = { ...base, ...defaults, id: Date.now() + Math.random() };
    segments.push(newSegment);
    updateUI();
}

function duplicateSegment(id) {
    const idx = segments.findIndex(s => s.id === id);
    if (idx !== -1) {
        pushHistory();
        const copy = JSON.parse(JSON.stringify(segments[idx]));
        copy.id = Date.now() + Math.random();
        segments.splice(idx + 1, 0, copy);
        updateUI();
    }
}

function removeSegment(id) {
    pushHistory();
    segments = segments.filter(s => s.id !== id);
    updateUI();
}

function clearAllSegments() {
    if (segments.length === 0) return;
    if (!confirm('すべてのセグメントを削除しますか？')) return;
    pushHistory();
    segments = [];
    updateUI();
}

function updateSegment(id, field, value) {
    const s = segments.find(s => s.id === id);
    if (!s) return;

    if (field.includes('power') || field.includes('pwr')) {
        const pct = parseFloat(value);
        if (!Number.isFinite(pct)) { updateUI(); return; }
        pushHistory();
        s[field] = Math.min(3.0, Math.max(0.10, pct / 100.0));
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

function renderSegmentsList() {
    const list = document.getElementById('segmentsList');
    if (!list) return;
    list.innerHTML = '';

    segments.forEach((s, index) => {
        const div = document.createElement('div');
        div.className = 'segment-item';
        div.setAttribute('draggable', 'true');
        div.dataset.id = s.id;
        div.dataset.index = index;

        div.addEventListener('dragstart', handleDragStart);
        div.addEventListener('dragenter', handleDragEnter);
        div.addEventListener('dragover', handleDragOver);
        div.addEventListener('dragleave', handleDragLeave);
        div.addEventListener('drop', handleDrop);
        div.addEventListener('dragend', handleDragEnd);

        const toPct = (val) => Math.round((val || 0) * 100);
        const inputStyle = 'background-color: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.2); color: white;';
        const selectOnClick = 'onclick="this.select()"';
        const wattBadge = (ratio) => `<span class="watt-badge" style="font-size:0.75rem; color:#ccc; margin-left:2px;">${toWatts(ratio)}W</span>`;

        let cardStyle = '';
        if (s.type === 'SteadyState') {
            cardStyle = `background-color: ${getZoneBg(s.power)}; border-color: ${getZoneColor(s.power)};`;
        } else if (['Warmup', 'CoolDown', 'Ramp'].includes(s.type)) {
            const startBg = getZoneBg(s.power_low);
            const endBg = getZoneBg(s.power_high);
            cardStyle = `background: linear-gradient(90deg, ${startBg}, ${endBg}); border-color: ${getZoneColor((s.power_low + s.power_high) / 2)};`;
        } else if (s.type === 'IntervalsT') {
            cardStyle = `background-color: ${getZoneBg(s.on_power)}; border-color: ${getZoneColor(s.on_power)};`;
        } else if (s.type === 'IntervalsBlock3') {
            cardStyle = `background: linear-gradient(90deg, ${getZoneBg(s.pwr1)}, ${getZoneBg(s.pwr2)}, ${getZoneBg(s.pwr3)}); border-color: ${getZoneColor(s.pwr2)};`;
        } else if (s.type === 'FreeRide') {
            cardStyle = `background-color: #333; border-color: #555;`;
        }
        div.style = cardStyle;

        let inputs = '';
        if (s.type !== 'IntervalsT' && s.type !== 'IntervalsBlock3') {
            inputs += `
                <div class="seg-input-group">
                    <label>Dur</label>
                    <input type="text" value="${formatTime(s.duration)}"
                           style="${inputStyle}" ${selectOnClick}
                           onchange="updateSegment(${s.id}, 'duration', this.value)">
                </div>
            `;
        }

        if (s.type === 'SteadyState') {
            inputs += `
                <div class="seg-input-group">
                    <label>Power(%)</label>
                    <input type="number" value="${toPct(s.power)}"
                           style="${inputStyle}" ${selectOnClick}
                           onchange="updateSegment(${s.id}, 'power', this.value)">
                    ${wattBadge(s.power)}
                </div>
            `;
        } else if (['Warmup', 'CoolDown', 'Ramp'].includes(s.type)) {
            inputs += `
                <div class="seg-input-group">
                    <label>Start(%)</label>
                    <input type="number" value="${toPct(s.power_low)}"
                           style="${inputStyle}" ${selectOnClick}
                           onchange="updateSegment(${s.id}, 'power_low', this.value)">
                    ${wattBadge(s.power_low)}
                </div>
                <div class="seg-input-group">
                    <label>End(%)</label>
                    <input type="number" value="${toPct(s.power_high)}"
                           style="${inputStyle}" ${selectOnClick}
                           onchange="updateSegment(${s.id}, 'power_high', this.value)">
                    ${wattBadge(s.power_high)}
                </div>
            `;
        } else if (s.type === 'IntervalsT') {
            inputs += `
                <div class="seg-input-group"><label>Reps</label><input type="number" value="${s.repeat}" style="${inputStyle}" ${selectOnClick} onchange="updateSegment(${s.id}, 'repeat', this.value)"></div>
                <div class="seg-input-group"><label>On</label><input type="text" value="${formatTime(s.on_duration)}" style="${inputStyle}" ${selectOnClick} onchange="updateSegment(${s.id}, 'on_duration', this.value)"></div>
                <div class="seg-input-group"><label>On(%)</label><input type="number" value="${toPct(s.on_power)}" style="${inputStyle}" ${selectOnClick} onchange="updateSegment(${s.id}, 'on_power', this.value)">${wattBadge(s.on_power)}</div>
                <div class="seg-input-group"><label>Off</label><input type="text" value="${formatTime(s.off_duration)}" style="${inputStyle}" ${selectOnClick} onchange="updateSegment(${s.id}, 'off_duration', this.value)"></div>
                <div class="seg-input-group"><label>Off(%)</label><input type="number" value="${toPct(s.off_power)}" style="${inputStyle}" ${selectOnClick} onchange="updateSegment(${s.id}, 'off_power', this.value)">${wattBadge(s.off_power)}</div>
            `;
        } else if (s.type === 'IntervalsBlock3') {
            inputs += `
                <div class="seg-input-group"><label>Reps</label><input type="number" value="${s.repeat}" style="${inputStyle}" ${selectOnClick} onchange="updateSegment(${s.id}, 'repeat', this.value)"></div>
                <div style="width:100%; height:1px; background:rgba(255,255,255,0.1); margin:5px 0;"></div>
                <div class="seg-input-group"><label>D1</label><input type="text" value="${formatTime(s.dur1)}" style="${inputStyle}" ${selectOnClick} onchange="updateSegment(${s.id}, 'dur1', this.value)"></div>
                <div class="seg-input-group"><label>P1(%)</label><input type="number" value="${toPct(s.pwr1)}" style="${inputStyle}" ${selectOnClick} onchange="updateSegment(${s.id}, 'pwr1', this.value)">${wattBadge(s.pwr1)}</div>
                <div class="seg-input-group"><label>D2</label><input type="text" value="${formatTime(s.dur2)}" style="${inputStyle}" ${selectOnClick} onchange="updateSegment(${s.id}, 'dur2', this.value)"></div>
                <div class="seg-input-group"><label>P2(%)</label><input type="number" value="${toPct(s.pwr2)}" style="${inputStyle}" ${selectOnClick} onchange="updateSegment(${s.id}, 'pwr2', this.value)">${wattBadge(s.pwr2)}</div>
                <div class="seg-input-group"><label>D3</label><input type="text" value="${formatTime(s.dur3)}" style="${inputStyle}" ${selectOnClick} onchange="updateSegment(${s.id}, 'dur3', this.value)"></div>
                <div class="seg-input-group"><label>P3(%)</label><input type="number" value="${toPct(s.pwr3)}" style="${inputStyle}" ${selectOnClick} onchange="updateSegment(${s.id}, 'pwr3', this.value)">${wattBadge(s.pwr3)}</div>
            `;
        }

        div.innerHTML = `
            <div class="drag-handle" title="Drag to reorder" style="color: rgba(255,255,255,0.7);">☰</div>
            <div class="segment-content-wrapper">
                <div class="segment-header">
                    <span class="segment-type" style="color: white; text-shadow: 0 1px 2px rgba(0,0,0,0.5);">
                        ${s.type === 'SteadyState' ? `Zone ${ZONES.indexOf(getZone(s.power)) + 1}` : escapeHtml(s.type)}
                    </span>
                    <div class="segment-actions">
                        <button class="btn-icon" onclick="duplicateSegment(${s.id})" title="Duplicate">❐</button>
                        <button class="btn-icon btn-remove" onclick="removeSegment(${s.id})" title="Remove" style="color:white; opacity:0.8;">&times;</button>
                    </div>
                </div>
                <div class="segment-details">${inputs}</div>
            </div>
        `;
        list.appendChild(div);
    });
}

// Drag functionality
function handleDragStart(e) {
    this.style.opacity = '0.4';
    dragSrcEl = this;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', this.dataset.index);
}

function handleDragOver(e) {
    if (e.preventDefault) e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    return false;
}

function handleDragEnter() {
    this.classList.add('over');
}

function handleDragLeave() {
    this.classList.remove('over');
}

function handleDrop(e) {
    if (e.stopPropagation) e.stopPropagation();
    if (dragSrcEl !== this) {
        pushHistory();
        const srcIdx = parseInt(dragSrcEl.dataset.index, 10);
        const destIdx = parseInt(this.dataset.index, 10);
        const item = segments[srcIdx];
        segments.splice(srcIdx, 1);
        segments.splice(destIdx, 0, item);
        updateUI();
    }
    return false;
}

function handleDragEnd() {
    this.style.opacity = '1';
    document.querySelectorAll('.segment-item').forEach(item => item.classList.remove('over'));
}

// --- XML Generation and Parsing Logic ---
function generateZWO(workout) {
    const meta = workout.metadata || {
        name: workout.name || "Untitled Workout",
        author: workout.author || "velo-ology",
        description: workout.description || "",
        sport_type: "bike",
        tags: workout.tags || []
    };
    const tags = normalizeTags(meta.tags);

    let xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`;
    xml += `<workout_file>\n`;
    xml += `    <author>${escapeXml(meta.author || "velo-ology")}</author>\n`;
    xml += `    <name>${escapeXml(meta.name || "Untitled Workout")}</name>\n`;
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
        } else if (s.type === 'Warmup' || s.type === 'CoolDown' || s.type === 'Ramp') {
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
        name: getName("name") || "Unknown Workout",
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

            if (type === 'Warmup' || type === 'CoolDown' || type === 'Ramp') {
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
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
}

function saveWorkout() {
    const workout = {
        metadata: {
            name: document.getElementById('workoutName').value || "My Workout",
            author: document.getElementById('workoutAuthor').value || "Zwifter",
            description: document.getElementById('workoutDesc').value || "",
            tags: normalizeTags(document.getElementById('workoutTags').value),
            sport_type: 'bike'
        },
        segments: segments
    };

    try {
        const xmlContent = generateZWO(workout);
        const filename = `${sanitizeFilename(workout.metadata.name)}.zwo`;
        triggerDownload(xmlContent, filename);
    } catch (e) {
        console.error("Error generating ZWO:", e);
        alert("Failed to generate ZWO file.");
    }
}

function findLibraryEntry(id) {
    if (String(id).startsWith('tmp_')) {
        return getTempSaves().find(i => String(i.id) === String(id)) || null;
    }
    if (typeof STATIC_WORKOUTS !== 'undefined') {
        return STATIC_WORKOUTS.find(i => String(i.id) === String(id)) || null;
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
        console.error("Error downloading from library:", e);
        alert("Failed to download workout.");
    }
}

function loadFile(event) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function (e) {
        try {
            const data = parseZWO(e.target.result);
            pushHistory();
            document.getElementById('workoutName').value = data.metadata.name;
            document.getElementById('workoutAuthor').value = data.metadata.author;
            document.getElementById('workoutDesc').value = data.metadata.description || "";
            document.getElementById('workoutTags').value = data.metadata.tags.join(', ');

            segments = data.segments.map(s => ({ ...s, id: Date.now() + Math.random() }));
            updateUI();
        } catch (err) {
            console.error(err);
            alert("Failed to parse ZWO file.");
        } finally {
            event.target.value = '';
        }
    };
    reader.readAsText(file);
}

// --- Workout Library & Temp Save ---
function openLibrary() {
    document.getElementById('libraryModal').style.display = 'flex';
    document.getElementById('libSaveName').value = document.getElementById('workoutName').value;
    renderLibrary();
}

function closeLibrary() {
    document.getElementById('libraryModal').style.display = 'none';
}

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
    const mainName = document.getElementById('workoutName').value.trim();
    const name = (customName && customName.trim()) || mainName || 'Untitled Workout';
    const lib = getTempSaves();

    const metadata = {
        name: name,
        author: document.getElementById('workoutAuthor').value || 'Zwifter',
        description: document.getElementById('workoutDesc').value || '',
        tags: normalizeTags(document.getElementById('workoutTags').value),
        sport_type: 'bike'
    };

    const newEntry = {
        id: 'tmp_' + Date.now(),
        name: name,
        date: new Date().toLocaleDateString() + ' ' + new Date().toLocaleTimeString(),
        segments: JSON.parse(JSON.stringify(segments)),
        metadata: metadata,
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

function loadLibraryItem(id) {
    const entry = findLibraryEntry(id);
    if (!entry) return;

    pushHistory();
    segments = JSON.parse(JSON.stringify(entry.segments));
    segments.forEach(s => s.id = Date.now() + Math.random());

    if (entry.metadata) {
        document.getElementById('workoutName').value = entry.metadata.name || entry.name;
        document.getElementById('workoutAuthor').value = entry.metadata.author || "Zwifter";
        document.getElementById('workoutDesc').value = entry.metadata.description || "";
        document.getElementById('workoutTags').value = normalizeTags(entry.metadata.tags).join(', ');
    } else {
        document.getElementById('workoutName').value = entry.name;
        document.getElementById('workoutAuthor').value = entry.author || "velo-ology";
        document.getElementById('workoutDesc').value = entry.description || "";
        document.getElementById('workoutTags').value = normalizeTags(entry.tags).join(', ');
    }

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
    dateEl.textContent = isTemp
        ? `${item.date || ''} • ${(item.segments || []).length} segs`
        : (item.description || '');
    info.appendChild(nameEl);
    info.appendChild(dateEl);

    const actions = document.createElement('div');
    actions.className = 'lib-actions';

    const loadBtn = document.createElement('button');
    loadBtn.className = 'lib-btn lib-load';
    loadBtn.textContent = 'Load';
    loadBtn.addEventListener('click', () => loadLibraryItem(item.id));
    actions.appendChild(loadBtn);

    const dlBtn = document.createElement('button');
    dlBtn.className = 'lib-btn lib-dl';
    dlBtn.textContent = 'DL';
    dlBtn.style.cssText = 'background:#444; color:white; border:none; padding:5px 10px; border-radius:4px; cursor:pointer;';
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
        const header = document.createElement('h4');
        header.style.cssText = 'color:#888; margin:0; padding:8px 12px;';
        header.textContent = 'Temp Saved (Local)';
        list.appendChild(header);
        tempSaves.forEach(item => list.appendChild(buildLibItemElement(item, true)));

        const hr = document.createElement('hr');
        hr.style.cssText = 'border-color:#444; margin:8px 0;';
        list.appendChild(hr);
    }

    const staticHeader = document.createElement('h4');
    staticHeader.style.cssText = 'color:#888; margin:0; padding:8px 12px;';
    staticHeader.textContent = 'Standard Library';
    list.appendChild(staticHeader);

    if (typeof STATIC_WORKOUTS === 'undefined' || STATIC_WORKOUTS.length === 0) {
        const msg = document.createElement('div');
        msg.style.cssText = 'padding:10px 12px; color:#666;';
        msg.textContent = 'No standard workouts found.';
        list.appendChild(msg);
    } else {
        STATIC_WORKOUTS.forEach(item => list.appendChild(buildLibItemElement(item, false)));
    }
}
