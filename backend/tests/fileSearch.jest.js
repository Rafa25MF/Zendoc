const { createFileSearchService } = require('../src/modules/funnel/fileSearch/service');

// Cria um ZIP mínimo sem depender de uma biblioteca de escrita no código de produção.
// Os formatos Office modernos e OpenDocument são contêineres ZIP com XML interno.
function crc32(buffer) {
    let crc = 0xffffffff;
    for (const byte of buffer) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) {
            crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
        }
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function createStoredZip(entries) {
    const localParts = [];
    const centralParts = [];
    let localOffset = 0;

    for (const entry of entries) {
        const name = Buffer.from(entry.name, 'utf8');
        const data = Buffer.from(entry.data, 'utf8');
        const checksum = crc32(data);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt32LE(checksum, 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(name.length, 26);
        localParts.push(local, name, data);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt32LE(checksum, 16);
        central.writeUInt32LE(data.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(name.length, 28);
        central.writeUInt32LE(localOffset, 42);
        centralParts.push(central, name);
        localOffset += local.length + name.length + data.length;
    }

    const centralDirectory = Buffer.concat(centralParts);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(centralDirectory.length, 12);
    end.writeUInt32LE(localOffset, 16);
    return Buffer.concat([...localParts, centralDirectory, end]);
}

describe('fileSearch service', () => {
    test('respects allowAiFileRead and file permission', async () => {
        const tenantData = {
            clinicId: 'c1',
            fileDocuments: [
                { id: 'f1', originalName: 'Guia Preparo.pdf', permitir_acesso_ia: true, status: 'ativo' },
                { id: 'f2', originalName: 'Contrato.pdf', permitir_acesso_ia: false, status: 'ativo' }
            ]
        };
        const service = createFileSearchService({
            storage: { exists: () => false, getBuffer: () => Buffer.from('') },
            saveDB: () => {},
            getTenantById: () => tenantData
        });
        const allowed = await service.searchFiles('c1', 'preparo', { tenantData, forAI: true, clinicAllowAI: true });
        expect(allowed.results[0].id).toBe('f1');
        const blocked = await service.searchFiles('c1', 'contrato', { tenantData, forAI: true, clinicAllowAI: true });
        expect(blocked.results.length).toBe(0);
    });

    test.each([
        ['document.docx', 'word/document.xml', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
        ['planilha.xlsx', 'xl/sharedStrings.xml', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
        ['slides.pptx', 'ppt/slides/slide1.xml', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
        ['texto.odt', 'content.xml', 'application/vnd.oasis.opendocument.text'],
        ['dados.ods', 'content.xml', 'application/vnd.oasis.opendocument.spreadsheet'],
        ['apresentacao.odp', 'content.xml', 'application/vnd.oasis.opendocument.presentation']
    ])('extracts safe XML text from %s', async (fileName, entryName, mimeType) => {
        const service = createFileSearchService({ storage: {} });
        const archive = createStoredZip([
            { name: 'metadata/ignored.xml', data: '<meta>nao deve aparecer</meta>' },
            { name: entryName, data: '<w:p><w:t>Consulta &amp; retorno &#x32;</w:t></w:p>' }
        ]);

        await expect(service.extractTextFromBuffer(archive, mimeType, fileName))
            .resolves.toContain('Consulta & retorno 2');
    });

    test('fails closed for empty, malformed and unsupported files', async () => {
        const service = createFileSearchService({ storage: {} });
        await expect(service.extractTextFromBuffer(Buffer.alloc(0), 'text/plain', 'empty.txt')).resolves.toBe('');
        await expect(service.extractTextFromBuffer(Buffer.from('not-a-zip'), 'application/octet-stream', 'bad.docx')).resolves.toBe('');
        await expect(service.extractTextFromBuffer(Buffer.from('raw'), 'application/octet-stream', 'legacy.rtf')).resolves.toBe('');
    });

    test('indexes text content, clamps oversized data and finds by content', async () => {
        const text = `${'x'.repeat(21000)} agendamento especial`;
        const tenantData = {
            clinicId: 'c1',
            fileDocuments: [{
                id: 'f-text',
                originalName: 'arquivo-generico.txt',
                mimeType: 'text/plain',
                storageKey: 'stored-text',
                permitir_acesso_ia: true,
                status: 'ativo'
            }]
        };
        const auditService = { create: jest.fn() };
        const service = createFileSearchService({
            storage: {
                exists: key => key === 'stored-text',
                getBuffer: () => Buffer.from(text)
            },
            auditService,
            saveDB: jest.fn()
        });

        const indexed = await service.ensureTextIndex(tenantData.fileDocuments[0], {});
        expect(indexed).toHaveLength(20000);

        tenantData.fileDocuments[0].text_index = 'orientacao para agendamento especial';
        const result = await service.searchFiles('c1', 'agendamento especial', {
            tenantData,
            actorId: 'test-actor'
        });
        expect(result.strategy).toBe('conteudo');
        expect(result.results[0].id).toBe('f-text');
        expect(auditService.create).toHaveBeenCalled();
    });
});
