'use strict';

async function loadDashboardPrefs() {
    return { order: [], hidden: [] };
}

async function saveDashboardPrefs() {
    return { ok: true };
}

function renderDashboardGrid() {
    return;
}

function showWidgetCustomizer() {
    return;
}

window.DashboardGrid = { loadDashboardPrefs, saveDashboardPrefs, renderDashboardGrid, showWidgetCustomizer };
