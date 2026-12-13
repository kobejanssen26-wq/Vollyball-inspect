"""Start de lokale testomgeving:  python run.py  ->  http://127.0.0.1:8000"""
import os
import sys
import webbrowser

import uvicorn

if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    if "--no-browser" not in sys.argv and not os.environ.get("PORT"):
        webbrowser.open(f"http://127.0.0.1:{port}")
    uvicorn.run("api.main:app", host=os.environ.get("HOST", "127.0.0.1"), port=int(os.environ.get("PORT", port)), log_level="info")
