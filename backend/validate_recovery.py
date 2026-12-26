"""Exercise a backend interruption using a separate server and temporary database."""
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx
import psutil
from websockets.sync.client import connect

def stop_server(proc):
    # Windows virtual environment launchers can have a separate Python child.
    try:
        parent=psutil.Process(proc.pid)
        children=parent.children(recursive=True)
    except psutil.NoSuchProcess:
        children=[]
    for child in children:
        try:child.terminate()
        except psutil.NoSuchProcess:pass
    if proc.poll() is None:proc.terminate()
    psutil.wait_procs(children,timeout=5)
    proc.wait(timeout=10)


def main():
    root=Path(__file__).resolve().parent
    base="http://127.0.0.1:18010"
    with tempfile.TemporaryDirectory() as folder:
        env={**os.environ,"AGRISAFE_DB":str(Path(folder)/"recovery.sqlite3")}
        def start():
            proc=subprocess.Popen([sys.executable,"-m","uvicorn","app.main:app","--host","127.0.0.1","--port","18010"],
                                  cwd=root,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            for _ in range(100):
                if proc.poll() is not None:raise RuntimeError("Test server exited")
                try:
                    if httpx.get(base+"/api/health",timeout=.5).status_code==200:return proc
                except httpx.HTTPError:pass
                time.sleep(.1)
            proc.terminate()
            raise RuntimeError("Test server did not start")
        proc=start()
        try:
            sid=httpx.post(base+"/api/simulations",json={"name":"Recovery test"}).json()["id"]
            httpx.post(base+f"/api/simulations/{sid}/start").raise_for_status()
            with connect(f"ws://127.0.0.1:18010/ws/simulation/{sid}") as ws:
                ws.recv(timeout=10)
                stop_server(proc)
            proc=start()
            record=httpx.get(base+f"/api/simulations/{sid}").json()
            assert record["status"]=="error",record
            assert "restart" in record["result"]["error"]
            with connect(f"ws://127.0.0.1:18010/ws/simulation/{sid}") as ws:
                assert ws.recv(timeout=5)
            print("Recovery passed: interrupted run retained, error reported, stream reconnects.")
        finally:
            stop_server(proc)


if __name__=="__main__":main()
