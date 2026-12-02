from fastapi import APIRouter

router = APIRouter()


@router.get("/items/{item_id}")
def read_item(item_id: int):
    return {"id": item_id}


@router.post(
    "/items")
def create_item(item: dict):
    return item
