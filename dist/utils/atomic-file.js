import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
/** Replace only after a complete, flushed write. Failed writes leave the old file intact. */
export function writeFileAtomic(file, content) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    let fd;
    try {
        fd = fs.openSync(temp, 'wx', 0o600);
        fs.writeFileSync(fd, content, 'utf8');
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = undefined;
        fs.renameSync(temp, file);
    }
    finally {
        if (fd !== undefined) {
            try {
                fs.closeSync(fd);
            }
            catch { }
        }
        try {
            fs.unlinkSync(temp);
        }
        catch { }
    }
}
//# sourceMappingURL=atomic-file.js.map