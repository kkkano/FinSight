# -*- coding: utf-8 -*-
"""
Conversation 模块
包含仍在运行时使用的会话上下文组件。

旧的 ConversationAgent / ConversationRouter / SchemaToolRouter 已退役。
当前研究主路径是 backend.agent_runtime。
"""

from backend.conversation.context import ContextManager, ConversationTurn, MessageRole

__all__ = [
    'ContextManager',
    'ConversationTurn', 
    'MessageRole',
]
