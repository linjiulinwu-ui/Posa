// 自动生成 —— 数据源是 prototype/character-fit/ai-protocol.js（唯一真源）。
// 生成器：prototype/character-fit/scripts/generate-ios-endpoints.mjs
// 改端点请改 ai-protocol.js，然后重跑生成器，别手改本文件。
import Foundation

enum AIEndpoint {
    static let providers: [String: (chat: String, models: String)] = [
        "deepseek": ("https://api.deepseek.com/chat/completions", "https://api.deepseek.com/models"),
        "openai": ("https://api.openai.com/v1/chat/completions", "https://api.openai.com/v1/models"),
        "anthropic": ("https://api.anthropic.com/v1/chat/completions", "https://api.anthropic.com/v1/models"),
        "gemini": ("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", "https://generativelanguage.googleapis.com/v1beta/openai/models"),
        "xai": ("https://api.x.ai/v1/chat/completions", "https://api.x.ai/v1/models"),
        "qwen": ("https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions", "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models"),
        "qwen_cn": ("https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions", "https://dashscope.aliyuncs.com/compatible-mode/v1/models"),
        "kimi": ("https://api.moonshot.cn/v1/chat/completions", "https://api.moonshot.cn/v1/models"),
        "minimax": ("https://api.minimax.io/v1/chat/completions", "https://api.minimax.io/v1/models"),
        "minimax_cn": ("https://api.minimaxi.com/v1/chat/completions", "https://api.minimaxi.com/v1/models"),
        "glm": ("https://open.bigmodel.cn/api/paas/v4/chat/completions", "https://open.bigmodel.cn/api/paas/v4/models"),
        "mistral": ("https://api.mistral.ai/v1/chat/completions", "https://api.mistral.ai/v1/models"),
        "groq": ("https://api.groq.com/openai/v1/chat/completions", "https://api.groq.com/openai/v1/models"),
        "openrouter": ("https://openrouter.ai/api/v1/chat/completions", "https://openrouter.ai/api/v1/models"),
    ]
    static let defaultProvider = "deepseek"
}
