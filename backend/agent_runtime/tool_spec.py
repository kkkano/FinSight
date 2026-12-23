"""模型工具的参数协议。schema、解析与执行前校验共用同一份定义。"""
from __future__ import annotations

from dataclasses import dataclass
import json
import math
import re
from typing import Callable

from .context import dumps


@dataclass
class ToolSpec:
    name: str
    description: str
    parameters: dict
    invoke: Callable
    financial: bool = False
    enveloped: bool = False
    max_args_bytes: int = 24_000

    def openai(self) -> dict:
        return {"type": "function", "function": {"name": self.name, "description": self.description[:1500],
                                                "parameters": self.parameters}}

    def validate(self, args: dict) -> dict:
        if not isinstance(args, dict):
            raise ValueError("tool_arguments_must_be_object")
        properties = self.parameters.get("properties", {})
        if any(key not in properties for key in args):
            raise ValueError("invalid_tool_arguments")
        if len(dumps(args).encode("utf-8")) > self.max_args_bytes:
            raise ValueError("tool_arguments_too_large")
        _validate(args, self.parameters)
        return args


def schema(properties: dict, required: list[str]) -> dict:
    return {"type": "object", "properties": properties, "required": required, "additionalProperties": False}


def _validate(value, contract, root=None):
    """只验证有限的 JSON Schema 协议，不推断任何文本意图。"""
    root = contract if root is None else root
    if "$ref" in contract:
        target = root
        if not contract["$ref"].startswith("#/"):
            raise ValueError("invalid_tool_schema")
        for part in contract["$ref"][2:].split("/"):
            target = target[part.replace("~1", "/").replace("~0", "~")]
        _validate(value, target, root)
    for alternatives in (contract.get("anyOf"), contract.get("oneOf")):
        if alternatives:
            matches = 0
            for branch in alternatives:
                try:
                    _validate(value, branch, root)
                    matches += 1
                except ValueError:
                    pass
            if matches == 0 or (alternatives is contract.get("oneOf") and matches != 1):
                raise ValueError("invalid_tool_arguments")
    for branch in contract.get("allOf", []):
        _validate(value, branch, root)
    types = {"object": isinstance(value, dict), "array": isinstance(value, list),
             "string": isinstance(value, str), "boolean": type(value) is bool,
             "integer": type(value) is int, "number": type(value) in {int, float}, "null": value is None}
    expected = contract.get("type")
    if expected and not any(types.get(kind, False) for kind in ([expected] if isinstance(expected, str) else expected)):
        raise ValueError("invalid_tool_arguments")
    if "enum" in contract and value not in contract["enum"] or "const" in contract and value != contract["const"]:
        raise ValueError("invalid_tool_arguments")
    if isinstance(value, dict):
        properties = contract.get("properties", {})
        if any(key not in value for key in contract.get("required", [])):
            raise ValueError("invalid_tool_arguments")
        for key, item in value.items():
            child = properties.get(key, contract.get("additionalProperties", {}))
            if child is False:
                raise ValueError("invalid_tool_arguments")
            if isinstance(child, dict):
                _validate(item, child, root)
    if isinstance(value, (list, str)):
        suffix = "Items" if isinstance(value, list) else "Length"
        if len(value) < contract.get("min" + suffix, 0) or len(value) > contract.get("max" + suffix, math.inf):
            raise ValueError("invalid_tool_arguments")
        if isinstance(value, list):
            for item in value:
                _validate(item, contract.get("items", {}), root)
        elif contract.get("pattern") and re.search(contract["pattern"], value) is None:
            raise ValueError("invalid_tool_arguments")
    if type(value) in {int, float} and not (math.isfinite(value) and contract.get("minimum", -math.inf) <= value <= contract.get("maximum", math.inf)):
        raise ValueError("invalid_tool_arguments")


def _json_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("invalid_tool_arguments")
        result[key] = value
    return result


def _invalid_json_constant(_value):
    raise ValueError("invalid_tool_arguments")


def parse_arguments(raw):
    if isinstance(raw, str):
        return json.loads(raw, parse_constant=_invalid_json_constant, object_pairs_hook=_json_object)
    return raw
