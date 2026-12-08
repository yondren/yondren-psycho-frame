---
name: author-cookbook
description: 用户用大白话描述反复出现的工作方式痛点时（"每次都要…"、"这帮 AI 各自搞一套"、"我希望以后共用一套"），把它整理成可复用的操作手册，并按工作流登记索引。
---

# 把用户痛点整理成 cookbook

## 1. 判定够格

重复出现、跨会话、可验证、有稳定做法，四条同时满足才写 cookbook；只有一次、或结论还在校验中，
先开 issue 或写报告。

## 2. 五问

先从 Issue 与已给出的需求找答案，缺少的信息再问：触发场景 / 现在的做法 / 为什么不行 / 正确做法 / 怎么验证。问不出来就给
草案并标注待确认，不用"应该""大概"填空。

## 3. 落地

```sh
psycho-frame cookbook new <slug> --title "<标题>"
```

Local 命令生成骨架、登记索引、登记字数预算；随后填步骤。Multica 用 `psycho-frame workflow knowledge create` 在项目 Docs 创建完整手册并登记 Docs 链接（参数见 [仓库工作流](../../../docs/workflows.md)）。重复出现的约束在根 `AGENTS.md` 或项目常驻上下文登记指向该 cookbook 的命令。

## 4. 验证

Local 通过 `pnpm verify:docs`；Multica 回读文档与索引并在 Issue 记录证据。步骤含可复制命令与失败处置；设计理由归决策，事故故事归 postmortem，任务进度归任务报告或 Issue。

判定标准、五问的展开与反模式对照表见 [authoring-cookbooks.md](../../../docs/cookbook/authoring-cookbooks.md)，如存在 Docs 引用，先执行 `psycho-frame workflow knowledge read docs/cookbook/authoring-cookbooks.md`。
