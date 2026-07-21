const fs = require('fs');
const path = require('path');

class LocalFSStorage {
    constructor(rootDir) {
        this.rootDir = rootDir;
        fs.mkdirSync(rootDir, { recursive: true });
    }

    resolvePath(key) {
        return path.join(this.rootDir, key);
    }

    putBuffer(key, buffer) {
        const target = this.resolvePath(key);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, buffer);
        return { key, path: target };
    }

    getBuffer(key) {
        return fs.readFileSync(this.resolvePath(key));
    }

    exists(key) {
        return fs.existsSync(this.resolvePath(key));
    }
}

module.exports = {
    LocalFSStorage
};
