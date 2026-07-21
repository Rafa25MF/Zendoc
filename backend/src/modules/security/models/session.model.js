function createSessionView(session) {
    return {
        id: session.id,
        user_id: session.user_id || null,
        clinica_id: session.clinica_id || null,
        role: session.role || null,
        user_name: session.user_name || null,
        user_email: session.user_email || null,
        device_info: session.device_info || {},
        ip: session.ip || null,
        expires_at: session.expires_at || null,
        revoked_at: session.revoked_at || null,
        suspicious: session.suspicious === true,
        created_at: session.created_at || null,
        last_seen_at: session.last_seen_at || session.last_used_at || session.created_at || null
    };
}

module.exports = {
    createSessionView
};
