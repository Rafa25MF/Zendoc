const path = require('path');
const { createReviewsService } = require('./services/reviews.service');
const { createReviewsController } = require('./controllers/reviews.controller');
const { createReviewsRouter } = require('./routes/reviews.routes');

function initReviewsModule(options) {
    const reviewPage = path.join(process.cwd(), 'frontend', 'marketing', 'pages', 'review-submit.html');
    const service = createReviewsService(options);
    const controller = createReviewsController({ service });
    const router = createReviewsRouter({
        controller,
        validateTenant: options.validateTenant,
        requireRoles: options.requireRoles,
        validateClinicAccess: options.validateClinicAccess,
        validateClinicAndRole: options.validateClinicAndRole
    });

    if (options.app) {
        options.app.use('/api/reviews', router);
        options.app.get('/r/:token', (req, res) => {
            return res.sendFile(reviewPage);
        });
        options.app.get('/reviews/submit', (req, res) => {
            return res.sendFile(reviewPage);
        });
    }

    return {
        service,
        controller,
        router,
        bootstrapTenant(tenantData) {
            service.ensureCollections(tenantData);
        }
    };
}

module.exports = { initReviewsModule };

