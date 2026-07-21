const { showPanelLoadError, clearPanelLoadError } = require('../clinic-app/assets/js/modules/panel-fallback');

describe('panel-fallback (e2e-ish)', () => {
    beforeEach(() => {
        document.body.innerHTML = `
            <section id="home">
                <div id="home-usage-banner"></div>
            </section>
        `;
    });

    test('renders fallback and clears it', () => {
        showPanelLoadError('Erro ao carregar', { onRetry: jest.fn() });
        const box = document.getElementById('home-load-error');
        expect(box).not.toBeNull();
        expect(box.textContent).toContain('Erro ao carregar');
        clearPanelLoadError();
        expect(box.classList.contains('hidden')).toBe(true);
    });
});
