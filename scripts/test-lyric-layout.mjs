import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {spawnSync} from 'node:child_process'
const root=path.resolve(process.argv[2]||fileURLToPath(new URL('../',import.meta.url)))
const runtime=fs.existsSync(path.join(root,'utils/lyric-player.js'))?root:path.join(root,'dist')
global.logger={info(){},warn(){},error(){},debug(){}}
const {playerPages,addTimelineBounds}=await import(pathToFileURL(path.join(runtime,'utils/lyric-player.js')).href)
for (const [n,count] of [[2,2],[24,2],[88,2],[89,3],[240,3]]) {
  const page = playerPages({}, 'x\n'.repeat(n))[0]
  assert.equal(page.columnCount,count)
  assert.equal(page.columns.length,count)
  assert.equal(page.columns.flat().length,n)
}
const lines=Array.from({length:95},(_,i)=>`[00:${String(i%60).padStart(2,'0')}]第${i}句 夜明けの風`)
const raw='[kana:'+'あ1'.repeat(1600)+']\n[ar:fixture]\n'+lines.join('\n')
const pages=playerPages({},raw)
assert.equal(pages.length,1);assert.equal(pages[0].lines.length,95);assert.ok(pages[0].cardWidth>=1120)
assert.ok(!JSON.stringify(pages).includes('kana:'))
const costs=pages[0].columns.map(col=>col.reduce((n,r)=>n+r.cost,0))
assert.ok(Math.max(...costs)-Math.min(...costs)<=1)
const longLines=Array.from({length:1400},(_,i)=>'第'+i+'句')
const many=playerPages({},longLines.join('\n'))
assert.ok(many.length>1);assert.deepEqual(many.flatMap(p=>p.lines),longLines)
const repeated=playerPages({},'[00:14.1][00:01.0]回来\n[00:07.2]出发')[0]
assert.deepEqual(repeated.lines,['回来','出发','回来'])
assert.deepEqual(playerPages({},'&#91;kana:あ1&#93;\n[Verse]\n[00:01]<00:01.100>正文')[0].lines,['[Verse]','正文'])
assert.deepEqual(playerPages({},'')[0].lines,['暂无可用歌词'])
{
 const song={songName:'边界',interval:214}
 const pages=playerPages(song,'[00:10.0]第一句\n[00:20.0]第二句')
 const bounded=addTimelineBounds(pages,214)
 assert.equal(bounded[0].interval,214)
 assert.equal(bounded[0].pageStart,10)
 assert.equal(bounded[0].pageEnd,214)
 assert.ok(!('pageStart' in pages[0]),'playerPages output stays unchanged for parity tests')
}
const asRoot=process.env.QQMUSIC_PYTHON_PLUGIN||path.resolve(root,'../qqmusic-plugin')
if(fs.existsSync(path.join(asRoot,'lyric_layout.py'))){
 const fixture={song:{songName:'测试',interval:214},raw}
 const code="import sys,json;sys.path.insert(0,sys.argv[1]);from lyric_layout import player_pages;f=json.load(sys.stdin);print(json.dumps(list(player_pages(f['song'],f['raw'])),ensure_ascii=False))"
 const result=spawnSync(process.env.QQMUSIC_TEST_PYTHON||'python',['-X','utf8','-c',code,asRoot],{input:JSON.stringify(fixture),encoding:'utf8'})
 assert.equal(result.status,0,result.stderr)
 assert.deepEqual(playerPages(fixture.song,raw),JSON.parse(result.stdout))
}
console.log('PASS LRC metadata cleanup, single-sheet 95 lines, balanced columns, bounded extremes, timestamps and Python/Node parity')
process.exit(0)
