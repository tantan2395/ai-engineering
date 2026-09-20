from app.models.resume import ResumeExtraction


def test_resume_extraction_validates_realistic_nested_payload():
    payload = {
        "name": "John Doe",
        "email": "john.doe@email.com",
        "skills": ["FastAPI", "PostgreSQL"],
        "experience": [
            {
                "company": "Acme Corp.",
                "title": "Backend Developer",
                "start_date": "2023-01",
                "end_date": None,
                "highlights": [
                    "Built REST APIs with FastAPI",
                    "Improved database query performance."
                ]
            }
        ],
        "education": [
            {
                "institution": "University of the Philippines",
                "degree": "Bachelor of Science",
                "field_of_study": "Computer Science",
                "graduation_year": 2022,
            }
        ]
    }
    
    resume = ResumeExtraction.model_validate(payload)
    
    assert resume.name == "John Doe"
    assert resume.skills == ["FastAPI", "PostgreSQL"]
    assert resume.experience[0].company == "Acme Corp."
    assert resume.experience[0].highlights[1] == "Improved database query performance."
    assert resume.education[0].graduation_year == 2022
   
   
def test_resume_extraction_defaults_omitted_collections_to_empty_lists():
    resume = ResumeExtraction.model_validate({"name": "Maria Santos"})

    assert resume.name == "Maria Santos"
    assert resume.skills == []
    assert resume.experience == []
    assert resume.education == []

    
