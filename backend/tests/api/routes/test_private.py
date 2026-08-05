"""Template test module. The app fixtures it star-imports below need a live
Postgres and the template's .env, so they are imported per module rather than
declared in a tests/api/conftest.py: an ancestor conftest would also load for
test_graph.py, and the graph API tests run without a database (task 0042).
"""

from fastapi.testclient import TestClient
from sqlmodel import Session, select

from app.core.config import settings
from app.models import User
from tests.app_fixtures import *  # noqa: F403


def test_create_user(client: TestClient, db: Session) -> None:
    r = client.post(
        f"{settings.API_V1_STR}/private/users/",
        json={
            "email": "pollo@listo.com",
            "password": "password123",
            "full_name": "Pollo Listo",
        },
    )

    assert r.status_code == 200

    data = r.json()

    user = db.exec(select(User).where(User.id == data["id"])).first()

    assert user
    assert user.email == "pollo@listo.com"
    assert user.full_name == "Pollo Listo"
