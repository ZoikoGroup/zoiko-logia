"""Ask Kriton chats kept on the server (platform bugs list, Bug 4, Dec 2026).

Chats lived only in the browser, so logging out, clearing browser data or
another device showed "No chats yet". The browser still keeps its own copy;
this one is the user's durable copy. Every read and write is scoped to the
signed-in user (and RLS enforces the same on PostgreSQL).
"""
from __future__ import annotations

import json

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.domains.kriton_workspace.models import KritonChat

MAX_CHATS = 200
MAX_CHAT_BYTES = 4 * 1024 * 1024


class ChatTooLarge(ValueError):
    pass


async def list_chats(db: AsyncSession, user_id: str) -> list[dict]:
    rows = (await db.execute(
        select(KritonChat).where(KritonChat.user_id == user_id)
        .order_by(KritonChat.client_updated_at.desc()).limit(MAX_CHATS)
    )).scalars().all()
    return [row.data for row in rows]


async def save_chat(db: AsyncSession, *, tenant_id: str, user_id: str, conversation_id: str, chat: dict) -> bool:
    """Store the chat unless a newer copy is already stored. True when stored."""
    if len(json.dumps(chat, ensure_ascii=False).encode("utf-8")) > MAX_CHAT_BYTES:
        raise ChatTooLarge("This chat is too large to save on the server.")
    chat = {**chat, "id": conversation_id}
    updated = int(chat.get("updatedAt") or 0)
    row = (await db.execute(select(KritonChat).where(
        KritonChat.user_id == user_id, KritonChat.conversation_id == conversation_id))).scalar_one_or_none()
    if row is not None and row.client_updated_at > updated:
        return False
    title = str(chat.get("title") or "")[:200]
    if row is None:
        db.add(KritonChat(tenant_id=tenant_id, user_id=user_id, conversation_id=conversation_id,
                          title=title, data=chat, client_updated_at=updated))
    else:
        row.title, row.data, row.client_updated_at = title, chat, updated
    await db.commit()
    return True


async def delete_chat(db: AsyncSession, user_id: str, conversation_id: str) -> None:
    await db.execute(delete(KritonChat).where(
        KritonChat.user_id == user_id, KritonChat.conversation_id == conversation_id))
    await db.commit()
