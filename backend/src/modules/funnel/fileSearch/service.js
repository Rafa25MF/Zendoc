const path = require('path');

const { LocalEncryptedStorage } = require(path.join(process.cwd(), 'modules', 'file-manager', 'storage', 'localEncryptedStorage'));
const fileRepo = require(path.join(process.cwd(), 'modules', 'file-manager', 'repositories', 'fileMetadataRepository'));

let pdfParse = null;
try { pdfParse = require('pdf-parse'); } catch (_) {}
let yauzl = null;
try { yauzl = require('yauzl'); } catch (_) {}
let tesseract = null;
try { tesseract = require('tesseract.js'); } catch (_) {}

const TEXT_MIME = new Set(['text/plain', 'application/json', 'text/csv']);
const OCR_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);

function normalizeText(value) {
    return String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function clampText(value, max = 10000) {
    const text = String(value || '').trim();
    if (!text) return '';
    return text.length > max ? text.slice(0, max) : text;
}

function scoreNameMatch(doc, query) {
    const name = normalizeText(doc.originalName || '');
    if (!name || !query) return 0;
    if (name === query) return 1;
    if (name.includes(query)) return 0.85;
    const words = query.split(' ').filter(Boolean);
    if (!words.length) return 0;
    const hits = words.filter(w => name.includes(w)).length;
    return hits ? Math.min(0.82, hits / words.length) : 0;
}

function scoreMetadataMatch(doc, query) {
    if (!query) return 0;
    const category = normalizeText(doc.categoria || '');
    const tags = Array.isArray(doc.tags) ? doc.tags.map(t => normalizeText(t)).join(' ') : '';
    const haystack = `${category} ${tags}`.trim();
    if (!haystack) return 0;
    if (haystack.includes(query)) return 0.6;
    const words = query.split(' ').filter(Boolean);
    const hits = words.filter(w => haystack.includes(w)).length;
    return hits ? Math.min(0.55, hits / words.length) : 0;
}

function scoreTextMatch(textIndex, query) {
    const haystack = normalizeText(textIndex || '');
    if (!haystack || !query) return 0;
    if (haystack.includes(query)) return 0.72;
    const words = query.split(' ').filter(Boolean);
    const hits = words.filter(w => haystack.includes(w)).length;
    return hits ? Math.min(0.65, hits / words.length) : 0;
}

async function extractTextWithPdfParse(buffer) {
    if (!pdfParse) return '';
    const data = await pdfParse(buffer);
    return data.text || '';
}

function resolveOfficeFileType(fileName, mimeType) {
    const extension = path.extname(String(fileName || '')).slice(1).toLowerCase();
    if (extension) return extension;
    const mime = String(mimeType || '').toLowerCase();
    if (mime.includes('wordprocessingml')) return 'docx';
    if (mime.includes('spreadsheetml')) return 'xlsx';
    if (mime.includes('presentationml')) return 'pptx';
    if (mime.includes('opendocument.text')) return 'odt';
    if (mime.includes('opendocument.spreadsheet')) return 'ods';
    if (mime.includes('opendocument.presentation')) return 'odp';
    if (mime.includes('rtf')) return 'rtf';
    return '';
}

function decodeXmlEntities(value) {
    return String(value || '')
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, decimal) => String.fromCodePoint(parseInt(decimal, 10)))
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&');
}

function officeXmlToText(xml) {
    return decodeXmlEntities(String(xml || '')
        .replace(/<(?:w:p|a:p|text:p|table:table-row|row)\b[^>]*>/gi, '\n')
        .replace(/<(?:w:tab|text:tab)\b[^>]*\/?\s*>/gi, '\t')
        .replace(/<[^>]+>/g, ' '))
        .replace(/[ \t]+/g, ' ')
        .replace(/\s*\n\s*/g, '\n')
        .trim();
}

function isRelevantOfficeEntry(fileType, entryName) {
    const normalized = String(entryName || '').replace(/\\/g, '/');
    if (fileType === 'docx') {
        return /^word\/(?:document|header\d*|footer\d*|footnotes|endnotes)\.xml$/i.test(normalized);
    }
    if (fileType === 'xlsx') {
        return /^xl\/(?:sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/i.test(normalized);
    }
    if (fileType === 'pptx') {
        return /^ppt\/(?:slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/i.test(normalized);
    }
    if (['odt', 'ods', 'odp'].includes(fileType)) return normalized === 'content.xml';
    return false;
}

async function extractTextWithOfficeArchive(buffer, fileName, mimeType) {
    if (!yauzl || !Buffer.isBuffer(buffer)) return '';
    const fileType = resolveOfficeFileType(fileName, mimeType);
    if (!['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp'].includes(fileType)) return '';

    const maxEntryBytes = 5 * 1024 * 1024;
    const maxTotalBytes = 20 * 1024 * 1024;
    const maxEntries = 100;

    return new Promise((resolve) => {
        let settled = false;
        let totalBytes = 0;
        let relevantEntries = 0;
        const textParts = [];
        const finish = (value = '') => {
            if (settled) return;
            settled = true;
            resolve(value);
        };

        yauzl.fromBuffer(buffer, { lazyEntries: true, validateEntrySizes: true }, (openError, zipFile) => {
            if (openError || !zipFile) return finish('');
            zipFile.on('error', () => finish(''));
            zipFile.on('end', () => finish(textParts.join('\n')));
            zipFile.on('entry', (entry) => {
                if (!isRelevantOfficeEntry(fileType, entry.fileName)) {
                    zipFile.readEntry();
                    return;
                }
                relevantEntries += 1;
                if (relevantEntries > maxEntries || entry.uncompressedSize > maxEntryBytes || totalBytes + entry.uncompressedSize > maxTotalBytes) {
                    zipFile.close();
                    finish('');
                    return;
                }
                zipFile.openReadStream(entry, (streamError, stream) => {
                    if (streamError || !stream) {
                        zipFile.readEntry();
                        return;
                    }
                    const chunks = [];
                    let entryBytes = 0;
                    stream.on('data', (chunk) => {
                        entryBytes += chunk.length;
                        if (entryBytes <= maxEntryBytes) chunks.push(chunk);
                    });
                    stream.on('error', () => {
                        zipFile.close();
                        finish('');
                    });
                    stream.on('end', () => {
                        if (entryBytes > maxEntryBytes) {
                            zipFile.close();
                            finish('');
                            return;
                        }
                        totalBytes += entryBytes;
                        textParts.push(officeXmlToText(Buffer.concat(chunks).toString('utf8')));
                        zipFile.readEntry();
                    });
                });
            });
            zipFile.readEntry();
        });
    });
}

async function extractTextWithTesseract(buffer) {
    if (!tesseract || typeof tesseract.recognize !== 'function') return '';
    const result = await tesseract.recognize(buffer, 'por');
    return result.data.text || '';
}

async function extractTextFromBuffer(buffer, mimeType, fileName) {
    if (!buffer || !buffer.length) return '';
    const normalized = String(mimeType || '').toLowerCase();
    if (TEXT_MIME.has(normalized)) {
        return buffer.toString('utf8');
    }
    if (normalized === 'application/pdf') {
        return await extractTextWithPdfParse(buffer);
    }
    if (OCR_MIME.has(normalized)) {
        return await extractTextWithTesseract(buffer);
    }
    if (normalized.includes('word') || normalized.includes('spreadsheet') || normalized.includes('msword') || normalized.includes('officedocument')) {
        return await extractTextWithOfficeArchive(buffer, fileName, mimeType);
    }
    return await extractTextWithOfficeArchive(buffer, fileName, mimeType);
}

function createFileSearchService(options) {
    const storageRoot = options.storageRoot || path.join(process.cwd(), 'uploads', 'file-manager');
    const storage = options.storage || new LocalEncryptedStorage(storageRoot);
    const saveDB = options.saveDB || (() => {});
    const auditService = options.auditService || null;
    const getTenantByClinic = options.getTenantByClinic || null;
    const getTenantById = options.getTenantById || null;

    function resolveTenant(clinicId, tenantData) {
        if (tenantData) return tenantData;
        if (getTenantByClinic) return getTenantByClinic(clinicId);
        if (getTenantById) return getTenantById(clinicId);
        return null;
    }

    function ensureTextIndexFields(doc) {
        if (!doc) return doc;
        if (doc.text_indexed === undefined) doc.text_indexed = false;
        if (doc.text_index === undefined) doc.text_index = '';
        return doc;
    }

    function canUseForAi(doc, options) {
        if (!options.forAI) return true;
        if (options.clinicAllowAI !== true) return false;
        return doc.permitir_acesso_ia === true;
    }

    async function ensureTextIndex(doc, options) {
        ensureTextIndexFields(doc);
        if (doc.text_indexed && doc.text_index) return doc.text_index;
        const enableExtraction = String(process.env.FUNNEL_ENABLE_FILE_TEXT_EXTRACT || '').toLowerCase() === 'true';
        const mime = String(doc.mimeType || doc.fileType || '');
        if (!enableExtraction && !TEXT_MIME.has(String(mime).toLowerCase())) {
            doc.text_indexed = true;
            doc.text_index = '';
            doc.text_indexed_at = new Date().toISOString();
            return '';
        }
        if (!doc.storageKey || !storage.exists(doc.storageKey)) {
            doc.text_indexed = true;
            doc.text_index = '';
            doc.text_indexed_at = new Date().toISOString();
            return '';
        }
        const buffer = storage.getBuffer(doc.storageKey);
        const text = await extractTextFromBuffer(buffer, mime, doc.originalName || 'arquivo');
        doc.text_index = clampText(text, 20000);
        doc.text_indexed = true;
        doc.text_indexed_at = new Date().toISOString();
        doc.text_index_source = mime;
        return doc.text_index;
    }

    function logFileAccess(tenantData, doc, options, action) {
        if (!tenantData || !doc) return;
        fileRepo.appendAccessLog(tenantData, {
            id: options.uuidv4 ? options.uuidv4() : `${Date.now()}-${doc.id}`,
            fileId: doc.id,
            patientId: doc.patientId,
            action,
            actorRole: options.actorRole || 'system',
            actor: options.actorName || 'system',
            createdAt: new Date().toISOString(),
            details: {
                ai_viewed: options.forAI === true,
                ip: options.ip || null,
                query: options.queryText || ''
            }
        });
        if (auditService?.create) {
            auditService.create('funnel_file_access', {
                tenantData,
                user: { userId: options.actorId || null },
                target: { type: 'file', id: doc.id },
                details: {
                    action,
                    ai_viewed: options.forAI === true
                }
            });
        }
    }

    async function searchFiles(clinicId, queryText, opts = {}) {
        const tenantData = resolveTenant(clinicId, opts.tenantData);
        if (!tenantData) {
            return { results: [], strategy: 'none', confidence: 0 };
        }
        fileRepo.ensureCollections(tenantData);
        const query = normalizeText(queryText);
        if (!query) return { results: [], strategy: 'none', confidence: 0 };

        const files = (tenantData.fileDocuments || [])
            .filter(doc => doc.status !== 'excluido_logico')
            .filter(doc => canUseForAi(doc, opts));

        const scored = files.map(doc => {
            const nameScore = scoreNameMatch(doc, query);
            const metaScore = scoreMetadataMatch(doc, query);
            const score = Math.max(nameScore, metaScore);
            return { doc, score, strategy: nameScore >= metaScore ? 'nome' : 'metadata' };
        });

        const best = scored.filter(r => r.score >= 0.6).sort((a, b) => b.score - a.score);
        if (best.length) {
            best.slice(0, 3).forEach(item => logFileAccess(tenantData, item.doc, { ...opts, queryText }, 'search'));
            return {
                results: best.slice(0, Number(opts.limit || 5)).map(item => ({ ...item.doc, score: item.score, match: item.strategy })),
                strategy: 'metadata',
                confidence: best[0].score
            };
        }

        const scanLimit = Math.max(1, Math.min(15, Number(opts.maxScan || process.env.FUNNEL_MAX_SCAN || 8)));
        const candidates = scored.sort((a, b) => b.score - a.score).slice(0, scanLimit);
        const indexed = [];
        for (const item of candidates) {
            const doc = item.doc;
            if (!canUseForAi(doc, opts)) continue;
            const textIndex = await ensureTextIndex(doc, opts);
            indexed.push({
                doc,
                score: Math.max(item.score, scoreTextMatch(textIndex, query))
            });
            logFileAccess(tenantData, doc, { ...opts, queryText }, 'search');
        }
        if (indexed.length) saveDB();
        const ranked = indexed.sort((a, b) => b.score - a.score);
        const filtered = ranked.filter(r => r.score >= 0.5);
        return {
            results: filtered.slice(0, Number(opts.limit || 5)).map(item => ({ ...item.doc, score: item.score, match: 'conteudo' })),
            strategy: 'conteudo',
            confidence: filtered[0]?.score || 0
        };
    }

    return {
        searchFiles,
        extractTextFromBuffer,
        ensureTextIndex
    };
}

module.exports = {
    createFileSearchService
};
