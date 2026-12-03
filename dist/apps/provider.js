import { loadPluginBase } from '../utils/plugin-base.js';
import Config from '../components/Config.js';
import { getCfg } from '../utils/common.js';
import { RE_PRIMARY, primaryProviderCommand } from '../utils/primary-provider.js';
export class qqmusicPrimaryProvider extends (await loadPluginBase()) {
    constructor() {
        super({ name: 'QQ音乐-主提供商', dsc: '全局默认搜歌与排行榜提供商', event: 'message', priority: 350,
            rule: [{ reg: RE_PRIMARY, fnc: 'provider' }] });
    }
    async provider(e) {
        return primaryProviderCommand(e, getCfg(), patch => Config.mergeConfig('qqmusic', patch));
    }
}
//# sourceMappingURL=provider.js.map