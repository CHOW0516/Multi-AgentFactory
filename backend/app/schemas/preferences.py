from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

Locale = Literal["en", "zh-Hans", "ms"]
ReplyLanguage = Literal["auto", "en", "zh-Hans", "ms"]


class Preferences(BaseModel):
    language: Locale = "en"
    chat_language: ReplyLanguage = "auto"
    theme: Literal["light", "dark"] = "light"
    popups: bool = True
    show_ping_mascot: bool = True
    all_alerts: bool = True  # admins only: also get every department's alerts
    ping_guide: bool = True  # problem spots glow and Ping's badge shakes
    tutorial_seen: bool = False  # false: the app offers the tutorial video after login


class PreferencesPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    language: Locale | None = None
    chat_language: ReplyLanguage | None = None
    theme: Literal["light", "dark"] | None = None
    popups: bool | None = None
    show_ping_mascot: bool | None = None
    all_alerts: bool | None = None
    ping_guide: bool | None = None
    tutorial_seen: bool | None = None


class ApprovalPolicyPatch(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    reminder_hours: float = Field(ge=0, le=8760)
    escalation_hours: float = Field(ge=0, le=8760)
    backup_approver_id: UUID | None
