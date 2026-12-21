import { loadPluginBase } from '../utils/plugin-base.js';
import { getCfg } from '../utils/common.js';
import { qqmusicSong } from './song.js';
import { qqmusicLogin } from './login.js';
import { RE_PLATFORM_FEATURES, platformFeatures } from '../utils/platform-features.js';
export class qqmusicPlatformFeatures extends (await loadPluginBase()) {
    constructor() { super({ name: 'QQ音乐-多音源功能', dsc: '网易云/酷狗浏览与三音源MV', event: 'message', priority: 330, rule: [{ reg: RE_PLATFORM_FEATURES, fnc: 'query' }] }); }
    async query(e) {
        return platformFeatures(e, getCfg(), args => new qqmusicSong().presentList(e, args), async (source, action) => {
            const original = e.msg;
            try {
                if (action === 'status') {
                    e.msg = '#qqm' + source + '状态';
                    return await new qqmusicSong().platformStatusCard(e);
                }
                const account = new qqmusicLogin();
                e.msg = '#qqm' + source + (action === 'login' ? '登录' : '清ck');
                if (action === 'logout') {
                    account.stopPoll(String(e.user_id || ''));
                    return await account.platformClearCookie(e);
                }
                return await account.platformQrLogin(e);
            }
            finally {
                e.msg = original;
            }
        });
    }
}
//# sourceMappingURL=music-platform.js.map