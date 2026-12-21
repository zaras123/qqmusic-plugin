import { components, defineConfig } from 'node-karin';
import { buildSchemas, getConfigData, setConfigData } from './web/schemas.js';
import { buildKarinComponents } from './web/components.js';
import { registerQqmusicConsole } from './utils/console-server.js';
const PLUGIN_ID = 'karin-plugin-qqmusic';
// 独立曲库管理保留原路由，不接管 Karin 的插件配置页。
registerQqmusicConsole();
export default defineConfig({
    info: {
        id: PLUGIN_ID,
        name: 'QQ音乐插件',
        author: { name: 'local', home: '' },
        icon: { color: '#31c27c' },
        description: 'QQ 音乐点歌 / 本地曲库投递 / 卡片解析 / 扫码登录',
    },
    components: async () => {
        const schemas = buildSchemas().filter(s => !s.field?.startsWith('qqmusicLibrary'));
        return buildKarinComponents(components, schemas, getConfigData());
    },
    save: async (config) => {
        const result = await setConfigData(config);
        return {
            success: result?.success === true,
            message: result?.message || (result?.success ? '保存成功' : '保存失败'),
        };
    },
});
//# sourceMappingURL=web.config.js.map