function createReportSnapshotModel(payload) {
    return {
        id: payload.id,
        clinica_id: payload.clinica_id,
        period: payload.period,
        kind: payload.kind,
        generated_at: payload.generated_at || new Date().toISOString(),
        data: payload.data || {}
    };
}

module.exports = {
    createReportSnapshotModel
};

