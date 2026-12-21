import pytest
from pydantic import ValidationError

from maniroc.schema import ProjectDocument, Slide, new_document


def slide(timeline, objects=None, **kw):
    objects = objects or [{"id": "o1", "type": "math", "latex": "x"},
                          {"id": "o2", "type": "text", "text": "Limite à droite de $f$"}]
    return Slide.model_validate({"id": "s1", "objects": objects, "timeline": timeline, **kw})


def item(id, effect, target="o1", start=0.0, duration=1.0, **kw):
    return {"id": id, "effect": effect, "target": target, "start": start, "duration": duration, **kw}


def test_new_document_is_valid():
    doc = new_document()
    assert ProjectDocument.model_validate_json(doc.model_dump_json()) == doc


def test_overlapping_effects_on_same_object_are_rejected():
    with pytest.raises(ValidationError, match="timeline:overlap"):
        slide([item("a", "Write", duration=2), item("b", "Indicate", start=1)])


def test_effects_on_different_objects_may_overlap():
    s = slide([item("a", "Write", duration=2), item("b", "FadeIn", target="o2", start=1)])
    assert s.total_seconds(30) == 2.0


def test_enter_must_be_first():
    with pytest.raises(ValidationError, match="enter_not_first"):
        slide([item("a", "Indicate"), item("b", "Write", start=2)])


def test_nothing_after_exit():
    with pytest.raises(ValidationError, match="after_exit"):
        slide([item("a", "FadeOut"), item("b", "Indicate", start=2)])


def test_unknown_target():
    with pytest.raises(ValidationError, match="unknown_target"):
        slide([item("a", "Write", target="nope")])


def test_duplicate_ids():
    with pytest.raises(ValidationError, match="duplicate_id"):
        slide([item("o1", "Write")])


def test_unknown_fields_rejected():
    with pytest.raises(ValidationError):
        slide([item("a", "Write", evil="x")])
    with pytest.raises(ValidationError):
        slide([], objects=[{"id": "o1", "type": "math", "latex": "x", "code": "import os"}])


def test_unknown_effect_rejected():
    with pytest.raises(ValidationError):
        slide([item("a", "exec")])


def test_forbidden_latex_rejected_in_document():
    with pytest.raises(ValidationError, match="latex:forbidden_command"):
        slide([], objects=[{"id": "o1", "type": "math", "latex": r"\input{/etc/passwd}"}])


def test_text_control_characters_rejected():
    # Text is LaTeX now: the same checker rejects control characters.
    with pytest.raises(ValidationError, match="latex:non_ascii"):
        slide([], objects=[{"id": "o1", "type": "text", "text": "a\x00b"}])


def test_total_seconds_rounds_up_to_frames_and_minimum_one_second():
    assert slide([item("a", "Write", duration=0.5)]).total_seconds(30) == 1.0
    s = slide([item("a", "Write", duration=1.01)])
    assert s.total_seconds(15) == pytest.approx(16 / 15)
    assert slide([]).total_seconds(30) == 1.0


def test_fixed_duration_must_cover_timeline():
    with pytest.raises(ValidationError, match="duration_shorter"):
        slide([item("a", "Write", duration=3)], duration=2.0)
    assert slide([item("a", "Write", duration=3)], duration=5.0).total_seconds(30) == 5.0


def test_position_bounds():
    with pytest.raises(ValidationError):
        slide([], objects=[{"id": "o1", "type": "math", "latex": "x", "position": [100, 0]}])


def test_old_documents_are_upgraded():
    """Documents saved before the French-only change keep loading."""
    doc = ProjectDocument.model_validate({
        "settings": {"language": "ary", "background": "#000000"},
        "slides": [{"id": "s1", "objects": [
            {"id": "o1", "type": "text", "text": "Bonjour", "font": "Noto Sans Arabic"}]}]})
    assert doc.settings.aspect == "16:9"
    assert doc.slides[0].objects[0].text == "Bonjour"


def test_text_object_is_checked_as_latex_text():
    with pytest.raises(ValidationError, match="latex:needs_math"):
        slide([], [{"id": "o1", "type": "text", "text": r"\frac{1}{2} sans dollars"}])
    with pytest.raises(ValidationError, match="latex:forbidden_command"):
        slide([], [{"id": "o1", "type": "text", "text": r"$x$ \input{x}"}])


def test_audio_clips_extend_auto_length_and_share_ids():
    s = slide([item("a1", "Write")], audio=[{"id": "c1", "asset": "a" * 32, "start": 0.5, "duration": 4}])
    assert s.total_seconds(30) == 4.5
    with pytest.raises(ValidationError, match="slide:duplicate_id"):
        slide([item("a1", "Write")], audio=[{"id": "a1", "asset": "a" * 32, "start": 0, "duration": 1}])


def test_vertical_format():
    from maniroc.schema import frame_size

    doc = new_document("9:16")
    assert doc.settings.aspect == "9:16"
    w, h = frame_size("9:16")
    assert w == 8.0 and h > 14


def into(target):
    return {"params": {"into": target}}


def test_transform_turns_one_object_into_another():
    s = slide([item("a", "Write"), item("t", "TransformMatchingShapes", start=1, **into("o2")),
               item("b", "Indicate", target="o2", start=2)])
    assert s.timeline[1].role == "transform"


@pytest.mark.parametrize("timeline, error", [
    ([item("t", "ReplacementTransform")], "bad_transform"),  # into missing
    ([item("t", "ReplacementTransform", **into("o1"))], "bad_transform"),  # into itself
    ([item("t", "ReplacementTransform", **into("nope"))], "bad_transform"),
    ([item("t", "FadeTransform", **into("o2")), item("b", "Indicate", start=2)], "after_exit"),
    ([item("t", "FadeTransform", **into("o2")), item("w", "Write", target="o2", start=2)], "before_transform"),
    ([item("t", "FadeTransform", start=1, **into("o2")), item("b", "Indicate", target="o2", start=0.5)],
     "before_transform"),
    ([item("a", "Indicate", **into("o2"))], "into_without_transform"),
])
def test_transform_rules(timeline, error):
    with pytest.raises(ValidationError, match=error):
        slide(timeline)


def test_one_object_comes_from_one_transform_only():
    objects = [{"id": f"o{k}", "type": "math", "latex": "x"} for k in (1, 2, 3)]
    with pytest.raises(ValidationError, match="bad_transform"):
        slide([item("t1", "FadeTransform", **into("o2")),
               item("t2", "FadeTransform", target="o3", **into("o2"))], objects)
