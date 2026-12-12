"""Loads and formats official Ascent AI Technologies course data."""

import json
from pathlib import Path
from typing import Any


def load_knowledge_base(courses_file: Path) -> dict[str, Any]:
    """Load the official company and course JSON file safely."""
    if not courses_file.exists():
        return {
            "company": {"name": "Ascent AI Technologies"},
            "learning_paths": [],
            "career_pathways": [],
            "tools_and_frameworks": {},
            "courses": [],
            "faqs": [],
        }

    with courses_file.open("r", encoding="utf-8") as handle:
        data = json.load(handle)

    company = data.get("company") or {}
    if not company.get("name"):
        company["name"] = "Ascent AI Technologies"

    return {
        "company": company,
        "learning_paths": data.get("learning_paths") or [],
        "career_pathways": data.get("career_pathways") or [],
        "tools_and_frameworks": data.get("tools_and_frameworks") or {},
        "courses": data.get("courses") or [],
        "faqs": data.get("faqs") or [],
    }


def _format_list(items: list[str] | str) -> str:
    if isinstance(items, str):
        return items
    return "; ".join(str(x).strip() for x in items if str(x).strip())


def format_knowledge_for_prompt(kb: dict[str, Any]) -> str:
    """Serialize the verified knowledge base into structured prompt context for Gemini."""
    company = kb.get("company", {})
    learning_paths = kb.get("learning_paths", [])
    career_pathways = kb.get("career_pathways", [])
    tools = kb.get("tools_and_frameworks", {})
    courses = kb.get("courses", [])
    faqs = kb.get("faqs", [])

    lines = ["=== OFFICIAL ASCENT AI TECHNOLOGIES KNOWLEDGE BASE ==="]

    lines.append("Company Details:")
    for key, value in company.items():
        if value in (None, "", []):
            continue
        if isinstance(value, list):
            lines.append(f"- {key}: {_format_list(value)}")
        else:
            lines.append(f"- {key}: {value}")

    if learning_paths:
        lines.append("\nOfficial Learning Paths:")
        for lp in learning_paths:
            seq = " -> ".join(lp.get("sequence", []))
            lines.append(f"- {lp.get('name')}: {seq}")

    if career_pathways:
        lines.append("\nOfficial Career Pathways:")
        for cp in career_pathways:
            lines.append(
                f"- {cp.get('pathway')} (Target Role: {cp.get('target_role')}, "
                f"Capstone: {cp.get('capstone')}, URL: {cp.get('course_url')})"
            )

    if tools:
        lines.append("\nTools & Frameworks Covered:")
        for group, items in tools.items():
            if items:
                lines.append(f"- {group}: {_format_list(items)}")

    if not courses:
        lines.append(
            "\nCourses: NONE CONFIGURED YET. "
            "No official courses, durations, schedules, or syllabi have been added."
        )
    else:
        lines.append(f"\nOfficial Courses ({len(courses)} total):")
        for idx, course in enumerate(courses, start=1):
            name = course.get("name") or course.get("title") or "Untitled Course"
            lines.append(f"\n[{idx}] {name} (Category: {course.get('category', 'N/A')})")
            if course.get("tags"):
                lines.append(f"  Tags: {_format_list(course['tags'])}")
            lines.append(f"  Source URL: {course.get('source_url', 'Not specified')}")
            lines.append(f"  Description: {course.get('description', 'Not specified')}")
            if course.get("course_objectives"):
                lines.append(
                    f"  Course Objectives: {_format_list(course['course_objectives'])}"
                )
            lines.append(
                f"  Eligibility: {course.get('eligibility', 'Not specified on the official website')}"
            )
            lines.append(
                f"  Prerequisites: {_format_list(course.get('prerequisites', 'Not specified on the official website'))}"
            )
            if course.get("target_audience"):
                lines.append(
                    f"  Target Audience: {_format_list(course['target_audience'])}"
                )
            if course.get("skills_covered"):
                lines.append(
                    f"  Skills Covered: {_format_list(course['skills_covered'])}"
                )
            if course.get("learning_outcomes"):
                lines.append(
                    f"  Learning Outcomes: {_format_list(course['learning_outcomes'])}"
                )

            modules = course.get("modules") or []
            if modules:
                lines.append(f"  Syllabus Modules ({len(modules)}):")
                for mod in modules:
                    m_num = mod.get("module_number", "")
                    m_name = mod.get("module_name", "")
                    subtopics = mod.get("subtopics") or []
                    if subtopics:
                        lines.append(
                            f"    - Module {m_num}: {m_name} | Subtopics: {', '.join(subtopics)}"
                        )
                    else:
                        lines.append(f"    - Module {m_num}: {m_name}")

    if faqs:
        lines.append("\nOfficial FAQs:")
        for faq in faqs:
            lines.append(f"- Q: {faq.get('question')} | A: {faq.get('answer')}")
    else:
        lines.append("\nOfficial FAQs: NONE CONFIGURED YET.")

    lines.append("=== END OF OFFICIAL KNOWLEDGE BASE ===")
    return "\n".join(lines)
