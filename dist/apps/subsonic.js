import { loadPluginBase } from '../utils/plugin-base.js';
import { getCfg } from '../utils/common.js';
import { RE_SUBSONIC, subsonicCommand } from '../utils/subsonic.js';
export class qqmusicSubsonic extends (await loadPluginBase()) {
    constructor() { super({ name: 'QQ音乐-自建音乐服务器', dsc: 'Navidrome/OpenSubsonic只读浏览与点歌', event: 'message', priority: 350, rule: [{ reg: RE_SUBSONIC, fnc: 'query' }] }); }
    async query(e) { return subsonicCommand(e, getCfg()); }
}
//# sourceMappingURL=subsonic.js.map