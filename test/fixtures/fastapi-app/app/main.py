from fastapi import FastAPI
from .routers import items

app = FastAPI(title="Inventory")
app.include_router(items.router)


@app.get("/health")
def health():
    return {"ok": True}
