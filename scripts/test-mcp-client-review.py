import importlib.util,unittest
import sys
sys.dont_write_bytecode = True
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
p=Path(__file__).resolve().parents[1]/'mcp_service/client.py'
spec=importlib.util.spec_from_file_location('qqm_client',p);client=importlib.util.module_from_spec(spec);spec.loader.exec_module(client)
class ClientTests(unittest.IsolatedAsyncioTestCase):
 async def run_result(self,result):
  session=SimpleNamespace(call_tool=AsyncMock(return_value=result))
  value=await client.call_once(session,{'id':'fixture','name':'qqmusic_play','arguments':{'keyword':'fixture'}})
  self.assertEqual(session.call_tool.call_args.kwargs['read_timeout_seconds'].total_seconds(),125)
  session.call_tool.assert_awaited_once()
  return value
 async def test_mcp_error_overrides_successful_looking_payload(self):
  value=await self.run_result(SimpleNamespace(isError=True,structuredContent={'ok':True},content=[]))
  self.assertEqual(value['ok'],False)
 async def test_legacy_text_and_only_boolean_ok(self):
  value=await self.run_result(SimpleNamespace(isError=False,content=[SimpleNamespace(type='text',text='{"ok":true}')]))
  self.assertIs(value['ok'],True)
  for raw in [[],{'ok':'false'},{'ok':1},None]:
   value=await self.run_result(SimpleNamespace(isError=False,structuredContent=raw,content=[]))
   self.assertIs(value['ok'],False)
if __name__=='__main__':unittest.main()
