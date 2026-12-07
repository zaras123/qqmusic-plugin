"""One permission-filtered help catalog and navigation for all AS themes."""
from __future__ import annotations
import copy
import json
import re
from pathlib import Path
from . import cards

CATALOG = json.loads(Path(__file__).with_name('help_catalog.json').read_text('utf8'))
KEYS = '|'.join(re.escape(c['key']) for c in CATALOG['categories']) + '|MCP|平台任务'
HELP_RE = re.compile(r'^#?(?:qqm|qq音乐|qm)\s*(?:(?:help|帮助)(?:\s*(全部|完整|all|full|'+KEYS+r'))?(?:\s*(\d+))?|('+KEYS+r')帮助(?:\s*(\d+))?)$',re.I)


def visible(sections, admin):
    out=[]
    for s in copy.deepcopy(sections):
        if (s.get('master') and not admin) or 'astrbot' not in s.get('frameworks',['astrbot']):continue
        s['items']=[i for i in s['items'] if (admin or not i.get('master')) and 'astrbot' in i.get('frameworks',['astrbot'])]
        if s['items']:out.append(s)
    return out


def build(cfg, version, admin=False, text='#qqm帮助'):
    match=HELP_RE.fullmatch(text.strip());key=(match.group(1) or match.group(3) or '') if match else ''
    page=int((match.group(2) or match.group(4) or '1')) if match else 1
    key={'mcp':'AI','平台任务':'刷歌'}.get(key.lower(),key)
    sections=visible(CATALOG['sections'],admin)
    from .features import PLATFORMS
    enabled=cfg.get('enabledSources',[]) if cfg.get('unlockV2') else []
    sources=[{'name':PLATFORMS[p][0]+'点歌','desc':'需已启用该音源，具体能力取决于后端','example':'#qqm'+(PLATFORMS[p][1] if len(PLATFORMS[p])>1 else p)+'点歌 关键词'} for p in enabled if p in PLATFORMS and p!='qq']
    if sources:sections.append({'title':'多平台音源','tag':'当前已启用','items':sources})
    data=cards.build_help_card_data(cfg=cfg,version=version)
    data.update(title='QQ音乐总帮助',subtitle='常用功能 · 全部分类入口',detail=True,full=True)
    categories=[c for c in CATALOG['categories'] if (admin or not c.get('master')) and 'astrbot' in c.get('frameworks',['astrbot'])]
    if not key:
        quick=next(s for s in sections if s['title']=='点歌播放')
        entries=[c for c in categories if c['key'] in ('发现','平台','自建','AI')]
        groups=[{'title':'常用命令','items':[{**i,'desc':''} for i in quick['items'][:4]]},
                {'title':'更多功能','items':[{'name':c['key'],'desc':'','example':'#qqm'+c['key']+'帮助'} for c in entries]}]
        if admin:groups.append({'title':'主人','items':[{'name':'管理','desc':'','example':'#qqm管理帮助'}]})
        data.update(sections=groups,subtitle='点歌 · 搜索 · 更多功能',detail=False,tip='完整手册：#qqm帮助 全部（可加页码）')
    else:
        category=next((c for c in categories if c['key'].lower()==key.lower()),None)
        if key.lower() not in ('全部','完整','all','full'):
            selected=[]
            for s in sections:
                if category and s['title'] in category['titles']:
                    s=copy.deepcopy(s)
                    s['items']=[i for i in s['items'] if (not category.get('include') or re.search(category['include'],i['name'])) and (not category.get('exclude') or not re.search(category['exclude'],i['name']))]
                    if s['items']:selected.append(s)
            sections=selected
            data['title']=(category['name'] if category else key)+'帮助'
        else:data['title']='QQ音乐全部帮助'
        rows=[(s,i) for s in sections for i in s['items']];total=max(1,(len(rows)+11)//12);page=max(1,min(page,total));groups=[]
        for s,i in rows[(page-1)*12:page*12]:
            if not groups or groups[-1]['title']!=s['title']:groups.append({'title':s['title'],'tag':s.get('tag',''),'items':[]})
            groups[-1]['items'].append(i)
        command='#qqm帮助 全部' if key.lower() in ('全部','完整','all','full') else '#qqm'+key+'帮助'
        data.update(sections=groups,subtitle=f'第 {page}/{total} 页 · 共 {len(rows)} 项',tip=f'返回：#qqm帮助；翻页：{command} 页码。'+('此分类仅主人可用或尚未接入本框架。' if not rows else '只读帮助不会自动执行任何操作。'))
    data['statCommands']=str(sum(len(s['items']) for s in data['sections']))
    return data


def format_text(data):
    return '\n\n'.join([data['title'],data['subtitle'],*['— '+s['title']+' —\n'+'\n'.join(i['name']+'：'+i['example']+'\n'+i['desc'] for i in s['items']) for s in data['sections']],data['tip']])


async def handle(plugin,event):
    from .updater import get_local_version
    data=build(plugin._cfg(),get_local_version(Path(__file__).parent),event.is_admin(),event.message_str)
    await plugin._reply_card_or_text(event,tpl_name='qqmusic-help',data=data,format_text=format_text)
    event.stop_event()
