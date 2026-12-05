"""JSON-lines host transport; all MCP protocol handled by the official SDK."""
import asyncio
import json
import os
import sys
from pathlib import Path
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


def emit(value):
    print(json.dumps(value,ensure_ascii=False),flush=True)


async def main():
    if sys.version_info < (3,12):
        raise RuntimeError('PYTHON_312_REQUIRED')
    params=StdioServerParameters(command=sys.executable,args=[str(Path(__file__).with_name('server.py'))],env=dict(os.environ))
    tasks=set()
    async with stdio_client(params) as (read,write):
        async with ClientSession(read,write) as session:
            await session.initialize()
            tools=(await session.list_tools()).tools
            emit({'type':'ready','names':[t.name for t in tools]})
            async def call(request):
                try:
                    result=await session.call_tool(request['name'],request.get('arguments',{}))
                    data=result.structuredContent
                    if data is None:data=json.loads(result.content[0].text)
                    emit({'id':request['id'],'result':data})
                except asyncio.CancelledError:raise
                except Exception:emit({'id':request.get('id',''),'result':{'ok':False,'code':'TRANSPORT_FAILED_NO_RETRY'}})
            try:
                while line:=await asyncio.to_thread(sys.stdin.readline):
                    if len(line)>65536:raise ValueError('INPUT_TOO_LARGE')
                    request=json.loads(line)
                    if len(tasks)>=32:emit({'id':request['id'],'result':{'ok':False,'code':'BUSY'}});continue
                    task=asyncio.create_task(call(request));tasks.add(task);task.add_done_callback(tasks.discard)
            finally:
                for task in tasks:task.cancel()
                await asyncio.gather(*tasks,return_exceptions=True)


if __name__=='__main__':
    try:asyncio.run(main())
    except Exception:emit({'type':'failed','code':'MCP_CLIENT_START_FAILED'});sys.exit(1)
