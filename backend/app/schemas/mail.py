import uuid

from pydantic import BaseModel, ConfigDict, Field


class DraftEmailInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    order_id: uuid.UUID
    request_id: uuid.UUID
    inbound_id: uuid.UUID | None = None
    document_ids: list[uuid.UUID] = Field(default_factory=list, max_length=10)


class OAuthStart(BaseModel):
    model_config = ConfigDict(extra='forbid')
    redirect_uri: str


class OAuthComplete(BaseModel):
    model_config = ConfigDict(extra='forbid')
    code: str
    state: str


class ResendInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    request_id: uuid.UUID
    acknowledge_unknown: bool = False


def outbound_json(row):
    return {key: getattr(row, key) for key in (
        'id', 'request_id', 'rfc822_message_id', 'order_id', 'inbound_id', 'recipient', 'subject', 'body',
        'document_ids', 'status', 'attempts', 'last_error', 'gmail_message_id', 'gmail_thread_id',
        'created_by', 'approved_by', 'created_at', 'sending_at', 'sent_at')}
