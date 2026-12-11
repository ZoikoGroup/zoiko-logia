"""Ask Kriton chats kept on the server (platform bugs list, Bug 4, Dec 2026).

Chats lived only in the browser, so logging out, clearing browser data or
another device lost them. kriton_chats holds each user's own copy, private to
that user by RLS like conversation_turns. Additive only: no existing table is
changed.

Revision ID: i4c5d6e7f8g9
Revises: h3b4c5d6e7f8
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "i4c5d6e7f8g9"
down_revision: Union[str, Sequence[str], None] = "h3b4c5d6e7f8"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if "kriton_chats" not in set(sa.inspect(bind).get_table_names()):
        op.create_table(
            "kriton_chats",
            sa.Column("id", sa.String(), primary_key=True),
            sa.Column("tenant_id", sa.String(), sa.ForeignKey("tenants.id"), nullable=False),
            sa.Column("user_id", sa.String(), sa.ForeignKey("users.id"), nullable=False),
            sa.Column("conversation_id", sa.String(), nullable=False),
            sa.Column("title", sa.String(), nullable=False, server_default=""),
            sa.Column("data", sa.JSON(), nullable=False),
            sa.Column("client_updated_at", sa.BigInteger(), nullable=False, server_default="0"),
            sa.Column("created_at", sa.DateTime(timezone=True)),
            sa.Column("updated_at", sa.DateTime(timezone=True)),
            sa.UniqueConstraint("user_id", "conversation_id", name="uq_kriton_chat"),
        )
        op.create_index("ix_kriton_chats_tenant_id", "kriton_chats", ["tenant_id"])
        op.create_index("ix_kriton_chats_user_id", "kriton_chats", ["user_id"])
    if bind.dialect.name == "postgresql":
        op.execute("ALTER TABLE kriton_chats ENABLE ROW LEVEL SECURITY")
        op.execute("ALTER TABLE kriton_chats FORCE ROW LEVEL SECURITY")
        op.execute("DROP POLICY IF EXISTS tenant_isolation_kriton_chats ON kriton_chats")
        op.execute(
            "CREATE POLICY tenant_isolation_kriton_chats ON kriton_chats USING ("
            "current_setting('app.tenant_id', true) IS NOT NULL AND current_setting('app.tenant_id', true) != '' "
            "AND tenant_id = current_setting('app.tenant_id', true) "
            "AND user_id = current_setting('app.user_id', true))"
        )


def downgrade() -> None:
    op.drop_table("kriton_chats")
