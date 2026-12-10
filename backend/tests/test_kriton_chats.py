"""Platform bugs list, Bug 4 (Dec 2026): Ask Kriton chats lived only in the
browser, so logging out, clearing browser data or another device showed
"No chats yet". They are now kept on the server, private to their user."""
import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.domains.kriton_workspace import chats
from app.domains.kriton_workspace.models import KritonChat


@pytest.fixture
async def db(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'chats.db'}")
    async with engine.begin() as conn:
        await conn.run_sync(KritonChat.__table__.create)
    async with async_sessionmaker(engine, expire_on_commit=False)() as session:
        yield session
    await engine.dispose()


def chat(conversation_id="conv-1", updated=1000, questions=("What is VAT?",)):
    return {"id": conversation_id, "title": questions[0], "createdAt": 1, "updatedAt": updated, "pinned": False,
            "turns": [{"id": f"t{i}", "query": q, "submittedQuery": q, "loading": False, "error": None,
                       "result": {"answer": {"text": f"Answer {i}"}}} for i, q in enumerate(questions)]}


async def save(db, data, user="u1", tenant="t1"):
    return await chats.save_chat(db, tenant_id=tenant, user_id=user, conversation_id=data["id"], chat=data)


async def test_every_question_and_answer_comes_back(db):
    await save(db, chat(questions=("What is VAT?", "Give me an example", "Why?")))
    [stored] = await chats.list_chats(db, "u1")
    assert [t["query"] for t in stored["turns"]] == ["What is VAT?", "Give me an example", "Why?"]
    assert stored["turns"][2]["result"]["answer"]["text"] == "Answer 2"


async def test_a_newer_copy_replaces_and_an_older_one_does_not(db):
    await save(db, chat(updated=1000, questions=("Q1",)))
    assert await save(db, chat(updated=2000, questions=("Q1", "Q2")))
    assert not await save(db, chat(updated=1500, questions=("Q1",)))
    [stored] = await chats.list_chats(db, "u1")
    assert len(stored["turns"]) == 2


async def test_chats_are_private_to_their_user(db):
    await save(db, chat("a"), user="u1")
    await save(db, chat("b"), user="u2")
    assert [c["id"] for c in await chats.list_chats(db, "u1")] == ["a"]
    assert [c["id"] for c in await chats.list_chats(db, "u2")] == ["b"]


async def test_most_recent_first_and_delete(db):
    await save(db, chat("old", updated=1))
    await save(db, chat("new", updated=9))
    assert [c["id"] for c in await chats.list_chats(db, "u1")] == ["new", "old"]
    await chats.delete_chat(db, "u1", "new")
    assert [c["id"] for c in await chats.list_chats(db, "u1")] == ["old"]


async def test_another_users_delete_removes_nothing(db):
    await save(db, chat("a"), user="u1")
    await chats.delete_chat(db, "u2", "a")
    assert len(await chats.list_chats(db, "u1")) == 1


async def test_an_oversized_chat_is_refused(db):
    big = chat(questions=("x" * (chats.MAX_CHAT_BYTES + 10),))
    with pytest.raises(chats.ChatTooLarge):
        await save(db, big)


def test_the_chat_table_is_row_level_secured():
    from app.main import _TENANT_POLICY_USING, _TENANT_SCOPED_TABLES
    assert "kriton_chats" in _TENANT_SCOPED_TABLES
    assert "user_id = current_setting('app.user_id', true)" in _TENANT_POLICY_USING["kriton_chats"]
