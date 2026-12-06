"""
Trestad Meets – serverregler för Synapse.

Alla rum (kanaler, grupper och DM) skapas av Trestads tjänstekonto efter att
Trestad-API:t har kontrollerat behörigheten. Den här modulen ser till att
ingen kan gå förbi API:t genom att prata direkt med Matrix:

* bara tjänstekontot får skapa rum, bjuda in, publicera rum eller skapa alias
* bara tjänstekontot får ändra rumsinställningar som påverkar säkerheten
  (vem som får gå med, behörighetsnivåer, historik, kryptering)
* ingen kan gå med i ett rum utan inbjudan
"""

from typing import Any, Literal

from synapse.api.errors import Codes
from synapse.module_api import NOT_SPAM, ModuleApi

# Rumsinställningar som bara tjänstekontot får ändra.
PROTECTED_STATE = {
    "m.room.join_rules",
    "m.room.power_levels",
    "m.room.history_visibility",
    "m.room.encryption",
    "m.room.guest_access",
    "m.room.server_acl",
    "m.room.canonical_alias",
    "m.room.aliases",
    "m.room.create",
    "m.room.tombstone",
    "m.room.third_party_invite",
}


class TrestadRules:
    def __init__(self, config: dict[str, Any], api: ModuleApi):
        self._bot = config["bot_user_id"]
        api.register_spam_checker_callbacks(
            user_may_create_room=self.user_may_create_room,
            user_may_invite=self.user_may_invite,
            user_may_send_3pid_invite=self.deny_all_4,
            user_may_join_room=self.user_may_join_room,
            user_may_create_room_alias=self.only_bot_2,
            user_may_publish_room=self.only_bot_2,
            user_may_send_state_event=self.user_may_send_state_event,
        )

    @staticmethod
    def parse_config(config: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(config.get("bot_user_id"), str):
            raise Exception("trestad_rules: bot_user_id saknas")
        return config

    def _verdict(self, allowed: bool) -> Literal["NOT_SPAM"] | Codes:
        return NOT_SPAM if allowed else Codes.FORBIDDEN

    async def user_may_create_room(self, user_id: str, room_config: Any = None):
        return self._verdict(user_id == self._bot)

    async def user_may_invite(self, inviter: str, invitee: str, room_id: str):
        return self._verdict(inviter == self._bot)

    async def deny_all_4(self, a: str, b: str, c: str, d: str):
        return Codes.FORBIDDEN

    async def only_bot_2(self, user_id: str, _other: Any):
        return self._verdict(user_id == self._bot)

    async def user_may_join_room(self, user_id: str, room_id: str, is_invited: bool):
        return self._verdict(user_id == self._bot or is_invited)

    async def user_may_send_state_event(self, user_id: str, room_id: str, event_type: str, state_key: str, content: Any):
        if event_type in PROTECTED_STATE:
            return self._verdict(user_id == self._bot)
        return NOT_SPAM
