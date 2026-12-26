"""PDF reports built from recorded simulation results."""
import io
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.graphics.shapes import Drawing, Line, PolyLine, String, Rect
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle


def make_report(name, config, result, samples):
    out=io.BytesIO()
    doc=SimpleDocTemplate(out,title="AgriSafe Twin simulation report")
    styles=getSampleStyleSheet()
    story=[]
    def paragraph(value,style="BodyText"):
        story.append(Paragraph(escape(str(value)),styles[style]))
    def table(rows):
        cells=[[Paragraph(escape(str(c)),styles["BodyText"]) for c in row] for row in rows]
        t=Table(cells,repeatRows=1,hAlign="LEFT")
        t.setStyle(TableStyle([("BACKGROUND",(0,0),(-1,0),colors.HexColor("#dce9dd")),
                               ("VALIGN",(0,0),(-1,-1),"TOP"),
                               ("LINEBELOW",(0,0),(-1,0),.5,colors.grey),
                               ("BOTTOMPADDING",(0,0),(-1,-1),6)]))
        story.append(t)
        story.append(Spacer(1,10))
    paragraph("AgriSafe Twin","Title")
    paragraph(name,"Heading2")
    paragraph("Simulation configuration","Heading2")
    rows=[["Parameter","Value"],["Braking strategy",config["braking_mode"]],
          ["Tractor mass",str(config["vehicle"]["tractor_mass_kg"])+" kg"],
          ["Road",str(config["road"]["surface"])+" / "+str(config["road"]["slope_deg"])+" degrees"],
          ["Duration",str(config["road"]["duration_s"])+" s"]]
    for i,t in enumerate(config["vehicle"]["trailers"],1):
        rows.append([f"Trailer {i}",f"{t['empty_mass_kg']} kg empty, {t['cargo_mass_kg']} kg cargo, lateral CG {t['cg_lateral_m']} m"])
    table(rows)
    paragraph("Complete input snapshot","Heading2")
    details=[["Parameter","Value"]]
    for section in ("vehicle","road"):
        for key,value in config[section].items():
            if key!="trailers":details.append([section+" / "+key.replace("_"," "),value])
    for i,trailer in enumerate(config["vehicle"]["trailers"],1):
        for key,value in trailer.items():
            details.append([f"Trailer {i} / "+key.replace("_"," "),value])
    table(details)
    paragraph("Measured results","Heading2")
    keys=[("braking_distance_m","Braking distance (m)"),("stopping_time_s","Stopping time (s)"),
          ("max_roll_deg","Maximum roll (degrees)"),("max_articulation_deg","Maximum articulation (degrees)"),
          ("max_wheel_slip","Maximum wheel slip"),("max_deceleration_mps2","Peak deceleration (m/s²)"),
          ("safety_index","Experimental safety index")]
    table([["Metric","Value"]]+[[label,result.get(key) if result.get(key) is not None else "Unavailable"] for key,label in keys])
    if len(samples)>1:
        paragraph("Recorded speed","Heading2")
        d=Drawing(450,130)
        d.add(Line(35,20,435,20,strokeColor=colors.grey))
        d.add(Line(35,20,35,115,strokeColor=colors.grey))
        xmax=max(s["time_s"] for s in samples) or 1
        ymax=max(s["speed_mps"] for s in samples) or 1
        points=[]
        stride=max(1,len(samples)//400)
        for s in samples[::stride]:
            points.extend([35+400*s["time_s"]/xmax,20+90*s["speed_mps"]/ymax])
        if len(points)>=4:d.add(PolyLine(points,strokeColor=colors.HexColor("#368653"),strokeWidth=1.5))
        d.add(String(35,4,"Time (s)",fontSize=9))
        d.add(String(40,116,f"Speed (m/s), maximum {ymax:.2f}",fontSize=9))
        story.append(d)
    paragraph("Safety events","Heading2")
    events=result.get("events",[])
    if events:table([["Time","Event"]]+[[e["time_s"],e["message"]] for e in events])
    else:paragraph("No sampled safety events were recorded.")
    paragraph("References and interpretation","Heading2")
    paragraph("Ideal braking distance = v² / (2 μg). Reaction distance = v × reaction time.")
    paragraph(f"Reference braking distance {result.get('ideal_braking_distance_m')} m. "
              f"Grade force {result.get('grade_force_n')} N. "
              f"Static stability factor {result.get('static_stability_factor')}.")
    paragraph("Review recommendations","Heading2")
    kinds={e["kind"] for e in events}
    recommendations=[]
    if kinds & {"rollover_risk","wheel_lift","load_imbalance"}:
        recommendations.append("Review cargo distribution and centre of gravity, then repeat at lower speed.")
    if kinds & {"trailer_swing","jackknife_risk"}:
        recommendations.append("Review hitch articulation and compare brake distribution under the same conditions.")
    if "wheel_slip" in kinds:
        recommendations.append("Inspect the wheel slip trace and compare braking on the selected surface.")
    if not result.get("stopped"):
        recommendations.append("Extend the simulated duration to measure stopping distance if the convoy stops.")
    for recommendation in recommendations or ["Review the recorded traces and repeat with alternative conditions."]:
        paragraph(recommendation)
    paragraph("Review the event trace and road conditions before interpreting the experimental index. "
              "A missing stopping distance means the convoy did not meet the stopping threshold within the run.")
    paragraph(result.get("model_note","Simplified experimental model."))
    paragraph("This model has no vehicle validation data and is not a certified safety assessment.")
    doc.build(story)
    out.seek(0)
    return out


def comparison_report(config, rows):
    out=io.BytesIO()
    styles=getSampleStyleSheet()
    def p(x): return Paragraph(escape(str(x)),styles["BodyText"])
    keys=["method","braking_distance_m","stopping_time_s","max_roll_deg",
          "max_articulation_deg","peak_wheel_slip","wheel_lift_events","rollover_events","safety_index"]
    story=[Paragraph("AgriSafe Twin comparison",styles["Title"]),
           p(f"Road: {config['road']['surface']}, grade {config['road']['slope_deg']} degrees"),Spacer(1,12)]
    distances=[r["braking_distance_m"] for r in rows if r.get("braking_distance_m") is not None]
    if distances:
        chart=Drawing(450,30+24*len(rows))
        chart.add(String(0,20+24*len(rows),"Measured braking distance (m)",fontSize=10))
        maximum=max(distances) or 1
        for i,row in enumerate(rows):
            y=12+24*(len(rows)-i-1)
            value=row.get("braking_distance_m")
            chart.add(String(0,y+4,row["method"],fontSize=9))
            if value is not None:
                chart.add(Rect(110,y,280*value/maximum,14,fillColor=colors.HexColor("#368653"),strokeColor=None))
                chart.add(String(395,y+4,str(value),fontSize=9))
            else:
                chart.add(String(110,y+4,"Unavailable",fontSize=9))
        story.append(chart)
    for row in rows:
        story.append(Paragraph(escape(row["method"]),styles["Heading2"]))
        story.append(Table([[p(k),p(row.get(k) if row.get(k) is not None else "Unavailable")]
                            for k in keys[1:]],hAlign="LEFT"))
    story.extend([Spacer(1,12),p("All methods use the same configuration. Results are experimental and have no vehicle certification.")])
    SimpleDocTemplate(out,title="AgriSafe Twin comparison").build(story)
    out.seek(0)
    return out
