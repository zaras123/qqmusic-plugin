from tests import fixtures as f
import importlib
import re
import hashlib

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
        for key in ['AI','自建','平台','管理']:self.assertIn('#qqm'+key+'帮助',commands)
        self.assertLessEqual(len(commands),9)
        self.assertTrue(all(not i['desc'] for section in data['sections'] for i in section['items']))
        for msg in ['#qqm帮助 全部 2','#qqmAI帮助','#qqmMCP帮助','#qqm帮助 自建','#qqmMV帮助']:
            self.assertRegex(msg,helpnav.HELP_RE)
            detail=helpnav.build({},'2.1.28',True,msg)
            self.assertTrue(detail['sections'],msg)

    def test_original_theme_designs_preserved(self):
        expected={'classic/help': '7e8b5171f73cc63ef0b08d18a9fc7763ddc6fea98cd1a145b7afe69cca98fc57', 'classic/guide': 'e1c4e755fd05a97c45ef3ba79e9d98bf1103ec24640dfeb14d8db8a08255271a', 'apple/help': 'f1723de8dcd491032b7772e45969652f5c6e32a573bb4f90a3659a0805c574fe', 'apple/guide': '724303c45d78a2aa2cec3647d6f09ae98f59336ac92bd32b136d8b4aa508d836', 'nebula/help': 'd01e7035113796a48579b136cb2245505344886a7f3c87979838b7f8959364c7', 'nebula/guide': 'fb7e52897049720411c80c623448fb911ca422413624a287c5c1ebf97a6e5b5e', 'multi/help': '63cca8c02483a2f74e2512194c90c77d011bfc55ffc9081355a061d5f476cece', 'multi/guide': '3578a3dd52ef0b607fd07b0a255389a1477797ffdca6b971773f7510cc9f8c7c'}
        for key,digest in expected.items():
            theme,kind=key.split('/')
            self.assertEqual(hashlib.sha256((f.ROOT/f'resources/themes/{theme}/qqmusic-{kind}.html').read_bytes().replace(b"\r\n", b"\n")).hexdigest(),digest)
