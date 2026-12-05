from tests import test_astrbot as f
import importlib
import re

helpnav=importlib.import_module(f.NAME+'.help_navigation')

class HelpNavigationTests(f.unittest.TestCase):
    def test_full_manual_pages_are_complete_and_identity_filtered(self):
        cfg={'unlockV2':True,'enabledSources':['audius','netease','subsonic']}
        for master in (False,True):
            first=helpnav.build(cfg,'2.1.28',master,'#qqm帮助 全部')
            total=int(re.search(r'共 (\d+) 项',first['subtitle'])[1]);seen=0
            for page in range(1,(total+11)//12+1):
                data=helpnav.build(cfg,'2.1.28',master,'#qqm帮助 全部 '+str(page))
                entries=[i for s in data['sections'] for i in s['items']]
                self.assertLessEqual(len(entries),12);seen+=len(entries)
                if not master:self.assertFalse([i for i in entries if i.get('master')])
            self.assertEqual(seen,total)

    def test_main_menu_and_new_subhelps(self):
        data=helpnav.build({},'2.1.28',True)
        commands=[i['example'] for s in data['sections'] for i in s['items']]
        for key in ['AI','自建','平台','MV','曲库','管理']:self.assertIn('#qqm'+key+'帮助',commands)
        for msg in ['#qqm帮助 全部 2','#qqmAI帮助','#qqmMCP帮助','#qqm帮助 自建','#qqmMV帮助']:
            self.assertRegex(msg,helpnav.HELP_RE)
            detail=helpnav.build({},'2.1.28',True,msg)
            self.assertTrue(detail['sections'],msg)

    def test_every_theme_shares_help_and_guide_geometry(self):
        texts=[]
        for theme in ['classic','apple','nebula','multi']:
            for kind in ['help','guide']:
                text=(f.ROOT/f'resources/themes/{theme}/qqmusic-{kind}.html').read_text('utf8')
                texts.append(re.sub(r':root\{[^}]+\}',':root{PALETTE}',text))
                self.assertNotIn('index < 8',text)
        self.assertEqual(len(set(texts)),1)
